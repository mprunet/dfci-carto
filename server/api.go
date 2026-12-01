package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"math"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync/atomic"
	"unicode"
	"unicode/utf8"
)

var (
	// 8 lettres : dictable à la radio en alphabet international (209 milliards de codes).
	groupRe = regexp.MustCompile(`^[A-Z]{8}$`)
	// Jeton secret du véhicule, généré par l'appli (au moins 128 bits d'aléa).
	tokenRe = regexp.MustCompile(`^[A-Za-z0-9_-]{32,128}$`)
)

const (
	maxNameLen  = 40
	maxBodySize = 1024
)

// Limites. Celles par IP sont larges car plusieurs téléphones peuvent partager
// une même IP chez un opérateur mobile. Le nombre de groupes créés par IP est
// borné par le Store (places rendues quand un groupe se vide).
type Limits struct {
	// Toutes les requêtes, par IP.
	Requests *Limiter
	// Changements de groupe, par véhicule (identifiant public).
	GroupChanges *Limiter
}

type API struct {
	store  *Store
	limits Limits
	// Origines autorisées (CORS) ; "*" : toutes.
	allowedOrigins []string
	// Proxys de confiance et plages Cloudflare, pour résoudre l'IP du client (voir realip.go).
	trustedProxies []*net.IPNet
	cloudflare     []*net.IPNet
	// welcome est le message affiché sur l'écran de démarrage de l'appli.
	welcome string
	// journal : entrées et sorties de groupe, pour retrouver l'auteur d'un abus
	// (heure, IP, véhicule, empreinte du groupe ; jamais les positions ni le code en clair).
	journal *log.Logger
	// Compteurs depuis la dernière ligne de statistiques (voir LogStats).
	entries, quotaRefused, rateLimited atomic.Int64
}

// LogStats écrit une ligne de statistiques dans le journal et remet les compteurs à zéro :
// véhicules et groupes actifs, entrées dans des groupes, refus (quota de groupes, excès de requêtes).
func (a *API) LogStats() {
	vehicles, groups := a.store.Stats()
	a.logf("stats vehicules=%d groupes=%d entrees=%d refus_quota=%d refus_debit=%d",
		vehicles, groups, a.entries.Swap(0), a.quotaRefused.Swap(0), a.rateLimited.Swap(0))
}

// groupFingerprint : empreinte du code de groupe pour le journal. Qui connaît le
// code retrouve son empreinte ; le journal seul ne donne pas les codes.
func groupFingerprint(group string) string {
	sum := sha256.Sum256([]byte("dfci-groupe:" + group))
	return hex.EncodeToString(sum[:6])
}

func (a *API) logf(format string, args ...any) {
	if a.journal != nil {
		a.journal.Printf(format, args...)
	}
}

func (a *API) Routes() http.Handler {
	mux := http.NewServeMux()
	// Une seule requête : on ne voit le groupe qu'en s'y signalant. Code de groupe
	// et jeton voyagent dans le corps et un en-tête, jamais dans l'URL : ils
	// n'apparaissent pas dans les journaux.
	mux.HandleFunc("POST /api/v1/signal", a.signal)
	mux.HandleFunc("GET /api/v1/welcome", a.getWelcome)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	return RealIPMiddleware(a.trustedProxies, a.cloudflare)(a.cors(a.rateLimit(mux)))
}

// L'appli tourne depuis une autre origine (capacitor://localhost, https://localhost, site web).
func (a *API) cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		if origin := a.corsOrigin(r.Header.Get("Origin")); origin != "" {
			h.Set("Access-Control-Allow-Origin", origin)
		}
		h.Add("Vary", "Origin")
		h.Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		h.Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		h.Set("Access-Control-Max-Age", "86400")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// corsOrigin renvoie la valeur d'Access-Control-Allow-Origin pour cette origine ("" : refusée).
func (a *API) corsOrigin(origin string) string {
	for _, allowed := range a.allowedOrigins {
		allowed = strings.TrimSpace(allowed)
		if allowed == "*" {
			return "*"
		}
		if origin != "" && origin == allowed {
			return origin
		}
	}
	return ""
}

func (a *API) rateLimit(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !a.limits.Requests.Allow(a.clientIP(r)) {
			a.rateLimited.Add(1)
			tooMany(w)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// clientIP : IP du client, déjà résolue par RealIPMiddleware dans r.RemoteAddr.
func (a *API) clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// publicID dérive l'identifiant visible des autres à partir du jeton secret :
// le connaître ne permet ni de retrouver le jeton ni d'agir sur le véhicule.
func publicID(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:8])
}

func bearerToken(r *http.Request) (string, bool) {
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	return token, ok && tokenRe.MatchString(token)
}

type signalRequest struct {
	// Group vide : le véhicule quitte son groupe (fin du partage de position).
	Group    string  `json:"group"`
	Name     string  `json:"name"`
	Lat      float64 `json:"lat"`
	Lng      float64 `json:"lng"`
	Accuracy float64 `json:"accuracy"`
}

type signalResponse struct {
	// Autres véhicules actifs du groupe (le véhicule qui signale n'y figure pas).
	Vehicles []Vehicle `json:"vehicles"`
}

func (a *API) signal(w http.ResponseWriter, r *http.Request) {
	token, ok := bearerToken(r)
	if !ok {
		httpError(w, http.StatusUnauthorized, "jeton de véhicule manquant ou invalide")
		return
	}
	var req signalRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBodySize))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		httpError(w, http.StatusBadRequest, "JSON invalide")
		return
	}
	id, ip := publicID(token), a.clientIP(r)

	if req.Group == "" {
		if group := a.store.GroupOf(id); group != "" {
			a.logf("sortie groupe=%s vehicule=%s ip=%s", groupFingerprint(group), id, ip)
		}
		a.store.Leave(id)
		writeJSON(w, signalResponse{Vehicles: []Vehicle{}})
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	switch {
	case !groupRe.MatchString(req.Group):
		httpError(w, http.StatusBadRequest, "code de groupe invalide (8 lettres)")
		return
	case !validName(req.Name):
		httpError(w, http.StatusBadRequest, "nom requis (40 caractères max, sans caractère de contrôle)")
		return
	case !validCoord(req.Lat, 90) || !validCoord(req.Lng, 180):
		httpError(w, http.StatusBadRequest, "coordonnées invalides")
		return
	case math.IsNaN(req.Accuracy) || req.Accuracy < 0 || req.Accuracy > 1e6:
		httpError(w, http.StatusBadRequest, "précision invalide")
		return
	}

	changing := req.Group != a.store.GroupOf(id)
	if changing && !a.limits.GroupChanges.Allow(id) {
		a.rateLimited.Add(1)
		tooMany(w)
		return
	}
	others, err := a.store.Signal(req.Group, Vehicle{ID: id, Name: req.Name, Lat: req.Lat, Lng: req.Lng, Accuracy: req.Accuracy}, ip)
	if err != nil && changing {
		a.limits.GroupChanges.Refund(id) // entrée refusée : le changement n'a pas eu lieu
	}
	switch {
	case errors.Is(err, ErrGroupQuota):
		a.quotaRefused.Add(1)
		tooMany(w)
		return
	case errors.Is(err, ErrServerFull) || errors.Is(err, ErrTooManyVehicles):
		httpError(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	if changing {
		a.entries.Add(1)
		a.logf("entree groupe=%s vehicule=%s nom=%q ip=%s", groupFingerprint(req.Group), id, req.Name, ip)
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, signalResponse{Vehicles: others})
}

func (a *API) getWelcome(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Cache-Control", "no-cache")
	writeJSON(w, map[string]string{"message": a.welcome})
}

// validName refuse les noms vides, trop longs, et les caractères de contrôle ou
// de mise en forme invisibles (inversion du sens du texte, etc.).
func validName(name string) bool {
	if name == "" || utf8.RuneCountInString(name) > maxNameLen || !utf8.ValidString(name) {
		return false
	}
	for _, c := range name {
		if unicode.IsControl(c) || unicode.Is(unicode.Cf, c) {
			return false
		}
	}
	return true
}

func validCoord(v, limit float64) bool {
	return !math.IsNaN(v) && v >= -limit && v <= limit
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

func tooMany(w http.ResponseWriter) {
	w.Header().Set("Retry-After", "60")
	httpError(w, http.StatusTooManyRequests, "trop de requêtes, réessayez dans une minute")
}

func httpError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]string{"error": msg})
}
