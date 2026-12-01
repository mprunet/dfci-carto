package main

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type fakeClock struct{ t time.Time }

func (c *fakeClock) now() time.Time { return c.t }

func newTestAPI() (*API, *fakeClock) {
	clock := &fakeClock{t: time.Date(2026, 7, 14, 12, 0, 0, 0, time.UTC)}
	store := NewStore(15*time.Minute, 1000, 100)
	store.now = clock.now
	limiter := func(burst int, period time.Duration) *Limiter {
		l := NewLimiter(burst, period)
		l.now = clock.now
		return l
	}
	limits := Limits{
		Requests:     limiter(300, time.Minute),
		GroupChanges: limiter(10, time.Hour),
	}
	return &API{store: store, limits: limits, allowedOrigins: []string{"*"}}, clock
}

const (
	tokenA = "jeton-secret-du-vehicule-A-0123456789"
	tokenB = "jeton-secret-du-vehicule-B-0123456789"
	ipA    = "198.51.100.1"
	ipB    = "198.51.100.2"
	// Saint-Martin-de-Londres et deux villages proches (< 20 km)
	lat0, lng0 = 43.7865, 3.7289
	lat1, lng1 = 43.7442, 3.6969
)

type req struct {
	method, path, body, token, ip string
	header                        map[string]string
}

func do(t *testing.T, h http.Handler, r req) *httptest.ResponseRecorder {
	t.Helper()
	if r.method == "" {
		r.method = "POST"
	}
	if r.path == "" {
		r.path = "/api/v1/signal"
	}
	if r.ip == "" {
		r.ip = ipA
	}
	hr := httptest.NewRequest(r.method, r.path, strings.NewReader(r.body))
	hr.RemoteAddr = r.ip + ":40000"
	if r.token != "" {
		hr.Header.Set("Authorization", "Bearer "+r.token)
	}
	for k, v := range r.header {
		hr.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, hr)
	return rec
}

func body(group, name string, lat, lng float64) string {
	return fmt.Sprintf(`{"group":%q,"name":%q,"lat":%v,"lng":%v,"accuracy":8}`, group, name, lat, lng)
}

// sendSignal envoie un signalement et renvoie les autres véhicules du groupe.
func sendSignal(t *testing.T, h http.Handler, token, ip, group, name string, lat, lng float64) []Vehicle {
	t.Helper()
	rec := do(t, h, req{body: body(group, name, lat, lng), token: token, ip: ip})
	if rec.Code != http.StatusOK {
		t.Fatalf("signal %s/%s: %d %s", group, name, rec.Code, rec.Body)
	}
	var resp signalResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	return resp.Vehicles
}

func tok(i int) string { return fmt.Sprintf("%s-%d", tokenA, i) }

// code(i) : code de groupe de 8 lettres distinct pour chaque i.
func code(prefix string, i int) string {
	return fmt.Sprintf("%s%c%c", prefix, 'A'+i/26%26, 'A'+i%26)
}

func names(vs []Vehicle) []string {
	out := []string{}
	for _, v := range vs {
		out = append(out, v.Name)
	}
	return out
}

func TestOnVoitLesAutresEnSeSignalantPuisIlsExpirent(t *testing.T) {
	api, clock := newTestAPI()
	h := api.Routes()

	if got := sendSignal(t, h, tokenA, ipA, "KILOALFA", "CCF Aubagne 2", lat0, lng0); len(got) != 0 {
		t.Fatalf("premier du groupe : personne d'autre attendu, %+v", got)
	}
	got := sendSignal(t, h, tokenB, ipB, "KILOALFA", "VLHR", lat1, lng1)
	if len(got) != 1 || got[0].Name != "CCF Aubagne 2" || got[0].ID != publicID(tokenA) {
		t.Fatalf("B doit voir A (et pas lui-même) : %+v", got)
	}

	clock.t = clock.t.Add(14 * time.Minute)
	if n := len(sendSignal(t, h, tokenB, ipB, "KILOALFA", "VLHR", lat1, lng1)); n != 1 {
		t.Fatalf("à 14 min A doit encore être visible, %d trouvé(s)", n)
	}
	clock.t = clock.t.Add(2 * time.Minute)
	if n := len(sendSignal(t, h, tokenB, ipB, "KILOALFA", "VLHR", lat1, lng1)); n != 0 {
		t.Fatalf("à 16 min A doit avoir disparu, %d trouvé(s)", n)
	}
	api.store.Purge()
	if api.store.total != 1 || len(api.store.groupOf) != 1 {
		t.Fatalf("la purge doit retirer A : total=%d groupOf=%v", api.store.total, api.store.groupOf)
	}
}

func TestOnNeVoitQueLesVehiculesAMoinsDe20km(t *testing.T) {
	api, _ := newTestAPI()
	h := api.Routes()
	// Montpellier est à ~23 km de Saint-Martin-de-Londres, Viols-le-Fort à ~5 km
	sendSignal(t, h, tok(1), ipA, "KILOALFA", "Montpellier", 43.6108, 3.8767)
	sendSignal(t, h, tok(2), ipA, "KILOALFA", "Viols-le-Fort", lat1, lng1)
	got := sendSignal(t, h, tokenA, ipA, "KILOALFA", "St Martin", lat0, lng0)
	if len(got) != 1 || got[0].Name != "Viols-le-Fort" {
		t.Fatalf("seul le véhicule à moins de 20 km est attendu: %v", names(got))
	}
}

func TestPasDAutreRequetePourVoirLesPositions(t *testing.T) {
	api, _ := newTestAPI()
	h := api.Routes()
	for _, path := range []string{"/api/v1/vehicles", "/api/v1/report", "/api/v1/groups/KILOALFA/vehicles"} {
		for _, method := range []string{"GET", "POST"} {
			if rec := do(t, h, req{method: method, path: path, body: `{"group":"KILOALFA"}`}); rec.Code != http.StatusNotFound && rec.Code != http.StatusMethodNotAllowed {
				t.Errorf("%s %s: attendu 404/405, obtenu %d", method, path, rec.Code)
			}
		}
	}
	if rec := do(t, h, req{body: body("KILOALFA", "A", lat0, lng0)}); rec.Code != http.StatusUnauthorized {
		t.Errorf("signal sans jeton: attendu 401, obtenu %d", rec.Code)
	}
}

func TestLeJetonSecretNestJamaisExpose(t *testing.T) {
	api, _ := newTestAPI()
	h := api.Routes()
	sendSignal(t, h, tokenA, ipA, "KILOALFA", "CCF", lat0, lng0)
	rec := do(t, h, req{body: body("KILOALFA", "VLHR", lat1, lng1), token: tokenB, ip: ipB})
	if strings.Contains(rec.Body.String(), tokenA) || !strings.Contains(rec.Body.String(), publicID(tokenA)) {
		t.Fatalf("réponse inattendue: %s", rec.Body)
	}
}

func TestUnMembreDuGroupeNePeutPasUsurperUnAutreVehicule(t *testing.T) {
	api, _ := newTestAPI()
	h := api.Routes()
	sendSignal(t, h, tokenA, ipA, "KILOALFA", "Victime", lat0, lng0)
	victimID := sendSignal(t, h, tokenB, ipB, "KILOALFA", "Attaquant", lat1, lng1)[0].ID

	// L'identifiant public ne sert pas de jeton
	if rec := do(t, h, req{body: body("KILOALFA", "Victime", 45, 1), token: victimID, ip: ipB}); rec.Code != http.StatusUnauthorized {
		t.Errorf("id public utilisé comme jeton: attendu 401, obtenu %d", rec.Code)
	}
	// Un autre jeton reste un autre véhicule : la victime n'a pas bougé
	got := sendSignal(t, h, tokenB, ipB, "KILOALFA", "Victime", lat1, lng1)
	if len(got) != 1 || got[0].ID != victimID || got[0].Lat != lat0 {
		t.Fatalf("le véhicule de la victime a été modifié: %+v", got)
	}
}

func TestQuitterOuChangerDeGroupeLaisseVisible2Minutes(t *testing.T) {
	for _, how := range []string{"code vide", "changement de groupe"} {
		t.Run(how, func(t *testing.T) {
			api, clock := newTestAPI()
			h := api.Routes()
			sendSignal(t, h, tokenB, ipB, "KILOALFA", "Membre", lat1, lng1)
			// L'intrus entre, lit la liste, puis s'en va aussitôt
			sendSignal(t, h, tokenA, ipA, "KILOALFA", "Intrus", lat0, lng0)
			if how == "code vide" {
				if rec := do(t, h, req{body: `{"group":""}`, token: tokenA}); rec.Code != http.StatusOK {
					t.Fatalf("quitter: %d %s", rec.Code, rec.Body)
				}
			} else {
				sendSignal(t, h, tokenA, ipA, "ZULUXRAY", "Intrus", lat0, lng0)
			}
			// Il reste visible des membres pendant 2 minutes : le prochain signalement le voit
			clock.t = clock.t.Add(119 * time.Second)
			if got := names(sendSignal(t, h, tokenB, ipB, "KILOALFA", "Membre", lat1, lng1)); len(got) != 1 || got[0] != "Intrus" {
				t.Fatalf("l'intrus doit rester visible 2 minutes après son départ: %v", got)
			}
			clock.t = clock.t.Add(2 * time.Second)
			if got := sendSignal(t, h, tokenB, ipB, "KILOALFA", "Membre", lat1, lng1); len(got) != 0 {
				t.Fatalf("l'intrus doit avoir disparu après 2 minutes: %v", names(got))
			}
			// Et il ne voit plus le groupe qu'il a quitté
			if how == "changement de groupe" {
				if got := sendSignal(t, h, tokenA, ipA, "ZULUXRAY", "Intrus", lat0, lng0); len(got) != 0 {
					t.Fatalf("l'intrus voit encore l'ancien groupe: %v", names(got))
				}
			}
		})
	}
}

func TestRevenirDansSonGroupeApresLAvoirQuitte(t *testing.T) {
	api, clock := newTestAPI()
	h := api.Routes()
	sendSignal(t, h, tokenA, ipA, "KILOALFA", "CCF", lat0, lng0)
	do(t, h, req{body: `{"group":""}`, token: tokenA})
	sendSignal(t, h, tokenA, ipA, "KILOALFA", "CCF", lat0, lng0)
	clock.t = clock.t.Add(5 * time.Minute)
	if got := sendSignal(t, h, tokenB, ipB, "KILOALFA", "VLHR", lat1, lng1); len(got) != 1 {
		t.Fatalf("le retour dans le groupe doit annuler le départ: %v", names(got))
	}
	if api.store.total != 2 {
		t.Fatalf("le véhicule ne doit pas compter deux fois: total=%d", api.store.total)
	}
}

func TestRequetesInvalides(t *testing.T) {
	api, _ := newTestAPI()
	h := api.Routes()
	cases := []struct {
		name string
		r    req
		want int
	}{
		{"sans jeton", req{body: body("KILOALFA", "A", 1, 1)}, 401},
		{"jeton trop court", req{body: body("KILOALFA", "A", 1, 1), token: "court"}, 401},
		{"groupe en minuscules", req{body: body("kiloalfa", "A", 1, 1), token: tokenA}, 400},
		{"code de 6 lettres", req{body: body("KILOAL", "A", 1, 1), token: tokenA}, 400},
		{"code de 9 lettres", req{body: body("KILOALFAX", "A", 1, 1), token: tokenA}, 400},
		{"ancien format", req{body: body("smdl0601", "A", 1, 1), token: tokenA}, 400},
		{"nom vide", req{body: body("KILOALFA", "  ", 1, 1), token: tokenA}, 400},
		{"nom trop long", req{body: body("KILOALFA", strings.Repeat("x", 41), 1, 1), token: tokenA}, 400},
		{"nom avec inversion de texte", req{body: body("KILOALFA", "CCF‮2", 1, 1), token: tokenA}, 400},
		{"nom avec caractère de contrôle", req{body: body("KILOALFA", "CCF\u0007", 1, 1), token: tokenA}, 400},
		{"latitude hors bornes", req{body: body("KILOALFA", "A", 91, 1), token: tokenA}, 400},
		{"champ inconnu", req{body: `{"group":"KILOALFA","name":"A","lat":1,"lng":1,"admin":true}`, token: tokenA}, 400},
		{"précision absurde", req{body: `{"group":"KILOALFA","name":"A","lat":1,"lng":1,"accuracy":1e9}`, token: tokenA}, 400},
		{"corps trop gros", req{body: `{"group":"KILOALFA","name":"` + strings.Repeat("x", 2000) + `"}`, token: tokenA}, 400},
		{"JSON cassé", req{body: `{"group":`, token: tokenA}, 400},
	}
	for _, c := range cases {
		if rec := do(t, h, c.r); rec.Code != c.want {
			t.Errorf("%s: attendu %d, obtenu %d %s", c.name, c.want, rec.Code, rec.Body)
		}
	}
}

func TestChangementsDeGroupeLimitesParVehicule(t *testing.T) {
	api, _ := newTestAPI()
	h := api.Routes()
	for i := range 10 {
		sendSignal(t, h, tokenA, ipA, code("AAAAAA", i), "A", lat0, lng0)
	}
	if rec := do(t, h, req{body: body("BBBBBBBB", "A", lat0, lng0), token: tokenA}); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("11e changement de groupe: attendu 429, obtenu %d", rec.Code)
	}
	// Rester dans son groupe reste possible
	sendSignal(t, h, tokenA, ipA, code("AAAAAA", 9), "A", lat0, lng0)
	// Un changement refusé par le Store (groupe plein) ne consomme pas le quota du véhicule
	api.store.maxPerGroup = 1
	if rec := do(t, h, req{body: body("KILOALFA", "B", lat0, lng0), token: tokenB}); rec.Code != http.StatusOK {
		t.Fatalf("création: %d", rec.Code)
	}
	for range 10 {
		do(t, h, req{body: body("KILOALFA", "C", lat0, lng0), token: tok(77)}) // 503 groupe plein
	}
	api.store.maxPerGroup = 100
	sendSignal(t, h, tok(77), ipA, "KILOALFA", "C", lat0, lng0)
}

// Quota de groupes : chaque IP peut avoir créé au plus 200 groupes vivants ;
// rejoindre un groupe existant ne coûte rien.
func TestQuotaDeGroupesParIP(t *testing.T) {
	api, _ := newTestAPI()
	h := api.Routes()
	for i := range 200 {
		sendSignal(t, h, tok(i), ipB, code("CCCCCC", i), "Camion", lat0, lng0)
	}
	rec := do(t, h, req{body: body("DDDDDDDD", "X", lat0, lng0), token: tok(500), ip: ipB})
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("201e groupe créé: attendu 429, obtenu %d", rec.Code)
	}
	// Rejoindre un groupe existant reste possible, les camions en place continuent, une autre IP n'est pas touchée
	sendSignal(t, h, tok(500), ipB, code("CCCCCC", 0), "X", lat0, lng0)
	sendSignal(t, h, tok(1), ipB, code("CCCCCC", 1), "Camion", lat0, lng0)
	sendSignal(t, h, tokenA, ipA, "EEEEEEEE", "Autre IP", lat0, lng0)
}

// Le camion démarre seul dans son groupe ; quand il rejoint un groupe existant,
// son groupe de départ se vide et la place revient à l'IP.
func TestRejoindreUnGroupeRendLaPlaceDuGroupeDeDepart(t *testing.T) {
	api, clock := newTestAPI()
	api.store.maxGroupsPerIP = 2
	h := api.Routes()
	sendSignal(t, h, tokenA, ipA, "COLONNEA", "Chef de colonne", lat0, lng0) // groupe entendu à la radio
	sendSignal(t, h, tokenB, ipB, "CAMIONUN", "CCF 1", lat1, lng1)
	sendSignal(t, h, tok(2), ipB, "CAMIONDE", "CCF 2", lat1, lng1)
	if rec := do(t, h, req{body: body("CAMIONTR", "CCF 3", lat1, lng1), token: tok(3), ip: ipB}); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("3e groupe pour une IP limitée à 2: attendu 429, obtenu %d", rec.Code)
	}
	// CCF 1 et CCF 2 entendent « COLONNEA » à la radio et le rejoignent
	got := names(sendSignal(t, h, tokenB, ipB, "COLONNEA", "CCF 1", lat1, lng1))
	if len(got) != 1 || got[0] != "Chef de colonne" {
		t.Fatalf("CCF 1 doit voir le chef de colonne: %v", got)
	}
	sendSignal(t, h, tok(2), ipB, "COLONNEA", "CCF 2", lat1, lng1)
	// Leurs groupes de départ se vident (après les 2 minutes de visibilité) : les places sont rendues
	clock.t = clock.t.Add(2*time.Minute + time.Second)
	api.store.Purge()
	if n := api.store.created[ipB]; n != 0 {
		t.Fatalf("places non rendues à l'IP: %d", n)
	}
	sendSignal(t, h, tok(3), ipB, "CAMIONTR", "CCF 3", lat1, lng1)
}

func TestLimiteGlobaleParIP(t *testing.T) {
	api, _ := newTestAPI()
	h := api.Routes()
	welcome := req{method: "GET", path: "/api/v1/welcome", ip: ipA}
	for range 300 {
		do(t, h, welcome)
	}
	if rec := do(t, h, welcome); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("301e requête: attendu 429, obtenu %d", rec.Code)
	}
	if rec := do(t, h, req{method: "GET", path: "/api/v1/welcome", ip: ipB}); rec.Code != http.StatusOK {
		t.Fatalf("une autre IP ne doit pas être bloquée: %d", rec.Code)
	}
}

func TestLimitesParIPDerriereLeProxy(t *testing.T) {
	api, _ := newTestAPI()
	api.trustedProxies, _ = ParseCIDRList([]string{"127.0.0.0/8"})
	h := api.Routes()
	viaProxy := func(client string) req {
		return req{method: "GET", path: "/api/v1/welcome", ip: "127.0.0.1", header: map[string]string{"X-Forwarded-For": client}}
	}
	for range 300 {
		do(t, h, viaProxy("203.0.113.9"))
	}
	if rec := do(t, h, viaProxy("203.0.113.9")); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("client derrière le proxy non limité: %d", rec.Code)
	}
	if rec := do(t, h, viaProxy("203.0.113.10")); rec.Code != http.StatusOK {
		t.Fatalf("un autre client derrière le proxy bloqué à tort: %d", rec.Code)
	}
	// Connexion directe d'une IP non approuvée : son X-Forwarded-For est ignoré
	direct := req{method: "GET", path: "/api/v1/welcome", ip: "203.0.113.9", header: map[string]string{"X-Forwarded-For": "1.2.3.4"}}
	if rec := do(t, h, direct); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("X-Forwarded-For falsifié accepté sur une connexion directe: %d", rec.Code)
	}
}

func TestLimitesMemoire(t *testing.T) {
	api, _ := newTestAPI()
	api.store = NewStore(15*time.Minute, 3, 2) // 3 véhicules au total, 2 par groupe
	h := api.Routes()
	sendSignal(t, h, tok(1), ipA, "GROUPEAA", "A", lat0, lng0)
	sendSignal(t, h, tok(2), ipA, "GROUPEAA", "A", lat0, lng0)
	if rec := do(t, h, req{body: body("GROUPEAA", "A", lat0, lng0), token: tok(3)}); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("3e véhicule du groupe: attendu 503, obtenu %d", rec.Code)
	}
	sendSignal(t, h, tok(1), ipA, "GROUPEAA", "A", lat1, lng1) // mise à jour d'un véhicule existant
	sendSignal(t, h, tok(4), ipA, "GROUPEBB", "A", lat0, lng0)
	if rec := do(t, h, req{body: body("GROUPECC", "A", lat0, lng0), token: tok(5)}); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("4e véhicule au total: attendu 503, obtenu %d", rec.Code)
	}
}

func TestMessageAccueil(t *testing.T) {
	api, _ := newTestAPI()
	api.welcome = "Service offert par Safe Pic Technologies"
	rec := do(t, api.Routes(), req{method: "GET", path: "/api/v1/welcome"})
	var got map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != http.StatusOK || got["message"] != api.welcome {
		t.Fatalf("GET /api/v1/welcome: %d %s", rec.Code, rec.Body)
	}
}

func TestCORS(t *testing.T) {
	api, _ := newTestAPI()
	api.allowedOrigins = []string{"https://m.dfci-carto.fr", " capacitor://localhost"}
	h := api.Routes()
	preflight := func(origin string) *httptest.ResponseRecorder {
		return do(t, h, req{method: "OPTIONS", header: map[string]string{"Origin": origin}})
	}
	for _, origin := range []string{"https://m.dfci-carto.fr", "capacitor://localhost"} {
		rec := preflight(origin)
		if rec.Code != http.StatusNoContent || rec.Header().Get("Access-Control-Allow-Origin") != origin ||
			!strings.Contains(rec.Header().Get("Access-Control-Allow-Headers"), "Authorization") {
			t.Errorf("origine autorisée %s: %d %v", origin, rec.Code, rec.Header())
		}
	}
	if got := preflight("https://site-malveillant.example").Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Errorf("origine non autorisée acceptée: %q", got)
	}
}

func TestDistance(t *testing.T) {
	// Paris (Notre-Dame) – Marseille (Vieux-Port) : ~661 km à vol d'oiseau
	if d := distance(48.8530, 2.3499, 43.2951, 5.3740); d < 655_000 || d > 667_000 {
		t.Fatalf("distance Paris–Marseille: %.0f m", d)
	}
	if d := distance(lat0, lng0, lat0, lng0); d != 0 {
		t.Fatalf("distance nulle attendue: %v", d)
	}
}

// Un espion s'approche, lit la liste puis saute loin : les véhicules qui étaient
// autour de lui le voient encore 2 minutes, marqué « parti », à sa position proche.
func TestSautDePositionVuCommeParti(t *testing.T) {
	api, clock := newTestAPI()
	h := api.Routes()
	sendSignal(t, h, tokenB, ipB, "KILOALFA", "CCF 1", lat1, lng1)
	sendSignal(t, h, tokenA, ipA, "KILOALFA", "Espion", lat0, lng0)
	clock.t = clock.t.Add(21 * time.Second)
	sendSignal(t, h, tokenA, ipA, "KILOALFA", "Espion", 0, 0) // loin de tout

	clock.t = clock.t.Add(90 * time.Second)
	got := sendSignal(t, h, tokenB, ipB, "KILOALFA", "CCF 1", lat1, lng1)
	if len(got) != 1 || got[0].Name != "Espion" || !got[0].Left || got[0].Lat != lat0 {
		t.Fatalf("l'espion doit rester visible « parti » à sa position proche: %+v", got)
	}
	clock.t = clock.t.Add(31 * time.Second)
	if got := sendSignal(t, h, tokenB, ipB, "KILOALFA", "CCF 1", lat1, lng1); len(got) != 0 {
		t.Fatalf("après 2 minutes, plus rien: %+v", got)
	}
}

// La position n'est mise à jour qu'une fois toutes les 20 secondes : impossible
// de balayer la France en rafale pour trouver un groupe.
func TestPositionMiseAJourAuPlusToutesLes20Secondes(t *testing.T) {
	api, clock := newTestAPI()
	h := api.Routes()
	sendSignal(t, h, tokenB, ipB, "KILOALFA", "CCF 1", lat1, lng1)
	sendSignal(t, h, tokenA, ipA, "KILOALFA", "Espion", 45, 1) // loin
	if got := sendSignal(t, h, tokenA, ipA, "KILOALFA", "Espion", lat0, lng0); len(got) != 0 {
		t.Fatalf("un saut 1 s après ne doit pas être pris en compte: %+v", got)
	}
	clock.t = clock.t.Add(20 * time.Second)
	if got := sendSignal(t, h, tokenA, ipA, "KILOALFA", "Espion", lat0, lng0); len(got) != 1 {
		t.Fatalf("après 20 s la nouvelle position compte: %+v", got)
	}
}

// Un véhicule qui quitte le groupe apparaît « parti » pendant 2 minutes.
func TestDepartMarqueParti(t *testing.T) {
	api, _ := newTestAPI()
	h := api.Routes()
	sendSignal(t, h, tokenA, ipA, "KILOALFA", "CCF 1", lat0, lng0)
	do(t, h, req{body: `{"group":""}`, token: tokenA})
	got := sendSignal(t, h, tokenB, ipB, "KILOALFA", "CCF 2", lat1, lng1)
	if len(got) != 1 || !got[0].Left {
		t.Fatalf("départ attendu marqué « parti »: %+v", got)
	}
}

// Le journal permet de retrouver l'IP à l'origine d'un faux véhicule, sans
// contenir ni positions ni code de groupe en clair.
func TestJournalDesEntreesEtSorties(t *testing.T) {
	api, _ := newTestAPI()
	var buf strings.Builder
	api.journal = log.New(&buf, "", 0)
	h := api.Routes()
	sendSignal(t, h, tokenA, ipA, "KILOALFA", "Faux CCF", lat0, lng0)
	sendSignal(t, h, tokenA, ipA, "KILOALFA", "Faux CCF", lat0, lng0) // même groupe : pas de nouvelle ligne
	do(t, h, req{body: `{"group":""}`, token: tokenA})
	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	want := []string{
		fmt.Sprintf(`entree groupe=%s vehicule=%s nom="Faux CCF" ip=%s`, groupFingerprint("KILOALFA"), publicID(tokenA), ipA),
		fmt.Sprintf(`sortie groupe=%s vehicule=%s ip=%s`, groupFingerprint("KILOALFA"), publicID(tokenA), ipA),
	}
	if len(lines) != 2 || lines[0] != want[0] || lines[1] != want[1] {
		t.Fatalf("journal inattendu:\n%s\nattendu:\n%s", buf.String(), strings.Join(want, "\n"))
	}
	for _, secret := range []string{"KILOALFA", tokenA, fmt.Sprint(lat0)} {
		if strings.Contains(buf.String(), secret) {
			t.Fatalf("le journal contient %q", secret)
		}
	}
}

// Ligne de statistiques : véhicules et groupes actifs, entrées et refus depuis la
// ligne précédente, sans donnée personnelle.
func TestLigneDeStatistiques(t *testing.T) {
	api, _ := newTestAPI()
	api.store.maxGroupsPerIP = 1
	var buf strings.Builder
	api.journal = log.New(&buf, "", 0)
	h := api.Routes()
	sendSignal(t, h, tokenA, ipA, "KILOALFA", "CCF 1", lat0, lng0)
	sendSignal(t, h, tokenB, ipB, "KILOALFA", "CCF 2", lat1, lng1)
	sendSignal(t, h, tok(1), ipB, "KILOALFA", "CCF 3", lat1, lng1)
	do(t, h, req{body: `{"group":""}`, token: tok(1), ip: ipB})                    // parti : ne compte plus
	do(t, h, req{body: body("ZULUXRAY", "X", lat0, lng0), token: tok(2), ip: ipA}) // refus : quota de groupes
	for range 301 {
		do(t, h, req{method: "GET", path: "/api/v1/welcome", ip: "203.0.113.50"}) // 1 refus : excès de requêtes
	}
	buf.Reset()
	api.LogStats()
	api.LogStats()
	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	want := []string{
		"stats vehicules=2 groupes=1 entrees=3 refus_quota=1 refus_debit=1",
		"stats vehicules=2 groupes=1 entrees=0 refus_quota=0 refus_debit=0",
	}
	if len(lines) != 2 || lines[0] != want[0] || lines[1] != want[1] {
		t.Fatalf("statistiques inattendues:\n%s\nattendu:\n%s", buf.String(), strings.Join(want, "\n"))
	}
}
