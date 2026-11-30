package main

import (
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

var (
	groupRe = regexp.MustCompile(`^[A-Za-z0-9_-]{6,64}$`)
	idRe    = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)
)

const maxNameLen = 40

type API struct {
	store         *Store
	allowedOrigin string
	// welcome est le message affiché sur l'écran de démarrage de l'appli.
	welcome string
}

func (a *API) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/groups/{group}/vehicles", a.list)
	mux.HandleFunc("PUT /api/v1/groups/{group}/vehicles/{id}", a.put)
	mux.HandleFunc("DELETE /api/v1/groups/{group}/vehicles/{id}", a.delete)
	mux.HandleFunc("GET /api/v1/welcome", a.getWelcome)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	return a.cors(mux)
}

// L'appli tourne depuis une autre origine (capacitor://localhost, https://localhost, site web).
func (a *API) cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", a.allowedOrigin)
		h.Set("Access-Control-Allow-Methods", "GET, PUT, DELETE, OPTIONS")
		h.Set("Access-Control-Allow-Headers", "Content-Type")
		h.Set("Access-Control-Max-Age", "86400")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

type putRequest struct {
	Name     string  `json:"name"`
	Lat      float64 `json:"lat"`
	Lng      float64 `json:"lng"`
	Accuracy float64 `json:"accuracy"`
}

func (a *API) put(w http.ResponseWriter, r *http.Request) {
	group, id, ok := pathParams(w, r)
	if !ok {
		return
	}
	var req putRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		httpError(w, http.StatusBadRequest, "JSON invalide")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	switch {
	case req.Name == "" || utf8.RuneCountInString(req.Name) > maxNameLen:
		httpError(w, http.StatusBadRequest, "nom requis (40 caractères max)")
		return
	case !validCoord(req.Lat, 90) || !validCoord(req.Lng, 180):
		httpError(w, http.StatusBadRequest, "coordonnées invalides")
		return
	case math.IsNaN(req.Accuracy) || req.Accuracy < 0:
		httpError(w, http.StatusBadRequest, "précision invalide")
		return
	}
	err := a.store.Put(group, Vehicle{ID: id, Name: req.Name, Lat: req.Lat, Lng: req.Lng, Accuracy: req.Accuracy})
	if errors.Is(err, ErrTooManyGroups) || errors.Is(err, ErrTooManyVehicles) {
		httpError(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) delete(w http.ResponseWriter, r *http.Request) {
	group, id, ok := pathParams(w, r)
	if !ok {
		return
	}
	a.store.Delete(group, id)
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) list(w http.ResponseWriter, r *http.Request) {
	group := r.PathValue("group")
	if !groupRe.MatchString(group) {
		httpError(w, http.StatusBadRequest, "code de groupe invalide")
		return
	}
	var bbox *BBox
	if raw := r.URL.Query().Get("bbox"); raw != "" {
		b, err := parseBBox(raw)
		if err != nil {
			httpError(w, http.StatusBadRequest, "bbox invalide (minLng,minLat,maxLng,maxLat)")
			return
		}
		bbox = &b
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(a.store.List(group, bbox))
}

func (a *API) getWelcome(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-cache")
	json.NewEncoder(w).Encode(map[string]string{"message": a.welcome})
}

func pathParams(w http.ResponseWriter, r *http.Request) (group, id string, ok bool) {
	group, id = r.PathValue("group"), r.PathValue("id")
	if !groupRe.MatchString(group) {
		httpError(w, http.StatusBadRequest, "code de groupe invalide")
		return "", "", false
	}
	if !idRe.MatchString(id) {
		httpError(w, http.StatusBadRequest, "identifiant de véhicule invalide")
		return "", "", false
	}
	return group, id, true
}

func parseBBox(raw string) (BBox, error) {
	parts := strings.Split(raw, ",")
	if len(parts) != 4 {
		return BBox{}, errors.New("4 valeurs attendues")
	}
	var v [4]float64
	for i, p := range parts {
		f, err := strconv.ParseFloat(strings.TrimSpace(p), 64)
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
			return BBox{}, errors.New("valeur invalide")
		}
		v[i] = f
	}
	if v[0] > v[2] || v[1] > v[3] {
		return BBox{}, errors.New("bbox inversée")
	}
	return BBox{MinLng: v[0], MinLat: v[1], MaxLng: v[2], MaxLat: v[3]}, nil
}

func validCoord(v, limit float64) bool {
	return !math.IsNaN(v) && v >= -limit && v <= limit
}

func httpError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]string{"error": msg})
}
