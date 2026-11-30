package main

import (
	"encoding/json"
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
	store := NewStore(15*time.Minute, 2, 2)
	store.now = clock.now
	return &API{store: store, allowedOrigin: "*"}, clock
}

func do(t *testing.T, h http.Handler, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func list(t *testing.T, h http.Handler, path string) []Vehicle {
	t.Helper()
	rec := do(t, h, "GET", path, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET %s: %d %s", path, rec.Code, rec.Body)
	}
	var out []Vehicle
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

const marseille = `{"name":"CCF Aubagne 2","lat":43.2965,"lng":5.3698,"accuracy":8}`

func TestSignalementPuisExpirationApres15Minutes(t *testing.T) {
	api, clock := newTestAPI()
	h := api.Routes()

	if rec := do(t, h, "PUT", "/api/v1/groups/sdis13-col1/vehicles/veh-00000001", marseille); rec.Code != http.StatusNoContent {
		t.Fatalf("PUT: %d %s", rec.Code, rec.Body)
	}
	got := list(t, h, "/api/v1/groups/sdis13-col1/vehicles")
	if len(got) != 1 || got[0].Name != "CCF Aubagne 2" || got[0].Lat != 43.2965 {
		t.Fatalf("liste inattendue: %+v", got)
	}

	clock.t = clock.t.Add(14 * time.Minute)
	if n := len(list(t, h, "/api/v1/groups/sdis13-col1/vehicles")); n != 1 {
		t.Fatalf("à 14 min le véhicule doit encore être visible, %d trouvé(s)", n)
	}
	clock.t = clock.t.Add(2 * time.Minute)
	if n := len(list(t, h, "/api/v1/groups/sdis13-col1/vehicles")); n != 0 {
		t.Fatalf("à 16 min le véhicule doit avoir disparu, %d trouvé(s)", n)
	}
	api.store.Purge()
	if len(api.store.groups) != 0 {
		t.Fatal("la purge doit supprimer le groupe vide")
	}
}

func TestLesGroupesSontCloisonnes(t *testing.T) {
	api, _ := newTestAPI()
	h := api.Routes()
	do(t, h, "PUT", "/api/v1/groups/sdis13-col1/vehicles/veh-00000001", marseille)
	if n := len(list(t, h, "/api/v1/groups/sdis83-col4/vehicles")); n != 0 {
		t.Fatalf("un autre groupe ne doit rien voir, %d trouvé(s)", n)
	}
}

func TestFiltreParZone(t *testing.T) {
	api, _ := newTestAPI()
	h := api.Routes()
	do(t, h, "PUT", "/api/v1/groups/sdis13-col1/vehicles/veh-00000001", marseille)
	if n := len(list(t, h, "/api/v1/groups/sdis13-col1/vehicles?bbox=5.3,43.2,5.4,43.4")); n != 1 {
		t.Fatalf("véhicule dans la zone attendu, %d trouvé(s)", n)
	}
	if n := len(list(t, h, "/api/v1/groups/sdis13-col1/vehicles?bbox=6.0,43.0,7.0,44.0")); n != 0 {
		t.Fatalf("véhicule hors zone renvoyé")
	}
}

func TestSignalementMisAJourEtSuppression(t *testing.T) {
	api, clock := newTestAPI()
	h := api.Routes()
	do(t, h, "PUT", "/api/v1/groups/sdis13-col1/vehicles/veh-00000001", marseille)
	clock.t = clock.t.Add(10 * time.Minute)
	do(t, h, "PUT", "/api/v1/groups/sdis13-col1/vehicles/veh-00000001", `{"name":"CCF Aubagne 2","lat":43.3,"lng":5.4,"accuracy":5}`)
	clock.t = clock.t.Add(10 * time.Minute)
	got := list(t, h, "/api/v1/groups/sdis13-col1/vehicles")
	if len(got) != 1 || got[0].Lat != 43.3 {
		t.Fatalf("la mise à jour doit prolonger et remplacer la position: %+v", got)
	}
	do(t, h, "DELETE", "/api/v1/groups/sdis13-col1/vehicles/veh-00000001", "")
	if n := len(list(t, h, "/api/v1/groups/sdis13-col1/vehicles")); n != 0 {
		t.Fatal("le véhicule doit disparaître après DELETE")
	}
}

func TestRequetesInvalides(t *testing.T) {
	api, _ := newTestAPI()
	h := api.Routes()
	cases := []struct{ method, path, body string }{
		{"PUT", "/api/v1/groups/abc/vehicles/veh-00000001", marseille},             // groupe trop court
		{"PUT", "/api/v1/groups/sdis13-col1/vehicles/x", marseille},                // id trop court
		{"PUT", "/api/v1/groups/sdis13-col1/vehicles/veh-00000001", `{"name":""}`}, // nom vide
		{"PUT", "/api/v1/groups/sdis13-col1/vehicles/veh-00000001", `{"name":"A","lat":91,"lng":0}`},
		{"PUT", "/api/v1/groups/sdis13-col1/vehicles/veh-00000001", `{"name":"A","lat":1,"lng":1,"admin":true}`},
		{"PUT", "/api/v1/groups/sdis13-col1/vehicles/veh-00000001", `{"name":"` + strings.Repeat("x", 41) + `","lat":1,"lng":1}`},
		{"GET", "/api/v1/groups/sdis13-col1/vehicles?bbox=1,2,3", ""},
		{"GET", "/api/v1/groups/sdis13-col1/vehicles?bbox=5,44,4,43", ""},
	}
	for _, c := range cases {
		if rec := do(t, h, c.method, c.path, c.body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s %s %s: attendu 400, obtenu %d", c.method, c.path, c.body, rec.Code)
		}
	}
}

func TestLimitesMemoire(t *testing.T) {
	api, _ := newTestAPI() // 2 groupes, 2 véhicules par groupe
	h := api.Routes()
	do(t, h, "PUT", "/api/v1/groups/groupe-1/vehicles/veh-00000001", marseille)
	do(t, h, "PUT", "/api/v1/groups/groupe-1/vehicles/veh-00000002", marseille)
	if rec := do(t, h, "PUT", "/api/v1/groups/groupe-1/vehicles/veh-00000003", marseille); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("3e véhicule: attendu 503, obtenu %d", rec.Code)
	}
	if rec := do(t, h, "PUT", "/api/v1/groups/groupe-1/vehicles/veh-00000001", marseille); rec.Code != http.StatusNoContent {
		t.Errorf("mise à jour d'un véhicule existant refusée: %d", rec.Code)
	}
	do(t, h, "PUT", "/api/v1/groups/groupe-2/vehicles/veh-00000001", marseille)
	if rec := do(t, h, "PUT", "/api/v1/groups/groupe-3/vehicles/veh-00000001", marseille); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("3e groupe: attendu 503, obtenu %d", rec.Code)
	}
}

func TestMessageAccueil(t *testing.T) {
	api, _ := newTestAPI()
	api.welcome = "Service offert par Safe Pic Technologies"
	rec := do(t, api.Routes(), "GET", "/api/v1/welcome", "")
	var got map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/welcome: %d %s", rec.Code, rec.Body)
	}
	if got["message"] != api.welcome {
		t.Fatalf("message inattendu: %q", got["message"])
	}
}

func TestCORS(t *testing.T) {
	api, _ := newTestAPI()
	rec := do(t, api.Routes(), "OPTIONS", "/api/v1/groups/sdis13-col1/vehicles/veh-00000001", "")
	if rec.Code != http.StatusNoContent || rec.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("pré-requête CORS: %d %v", rec.Code, rec.Header())
	}
}
