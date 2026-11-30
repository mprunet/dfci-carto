package main

// Tests repris de Site-Backend (handlers/realip_test.go), plus le cas des
// lignes X-Forwarded-For multiples.

import (
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func mustParseCIDRs(t *testing.T, list ...string) []*net.IPNet {
	t.Helper()
	out, err := ParseCIDRList(list)
	if err != nil {
		t.Fatalf("ParseCIDRList: %v", err)
	}
	return out
}

// runRealIP fait passer une requête par RealIPMiddleware et renvoie le
// RemoteAddr vu par le handler suivant. xff peut contenir plusieurs lignes.
func runRealIP(t *testing.T, trusted, cf []*net.IPNet, remoteAddr, cfHdr string, xff ...string) string {
	t.Helper()
	var seen string
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = r.RemoteAddr
	})
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.RemoteAddr = remoteAddr
	for _, line := range xff {
		req.Header.Add("X-Forwarded-For", line)
	}
	if cfHdr != "" {
		req.Header.Set("Cf-Connecting-Ip", cfHdr)
	}
	RealIPMiddleware(trusted, cf)(next).ServeHTTP(httptest.NewRecorder(), req)
	return seen
}

// Via Cloudflare : CF-Connecting-IP contient le vrai client.
func TestRealIP_CFInChain_UsesConnectingIP(t *testing.T) {
	trusted := mustParseCIDRs(t, "127.0.0.0/8")
	cf := mustParseCIDRs(t, "173.245.48.0/20")
	if got := runRealIP(t, trusted, cf, "127.0.0.1:12345", "203.0.113.5", "203.0.113.5, 173.245.48.10"); got != "203.0.113.5" {
		t.Errorf("got %q, want 203.0.113.5 (CF-Connecting-IP)", got)
	}
}

// Le client ajoute une fausse IP en tête de X-Forwarded-For : ignorée.
func TestRealIP_SpoofXFF_CFOverrides(t *testing.T) {
	trusted := mustParseCIDRs(t, "127.0.0.0/8")
	cf := mustParseCIDRs(t, "173.245.48.0/20")
	if got := runRealIP(t, trusted, cf, "127.0.0.1:12345", "203.0.113.5", "1.2.3.4, 203.0.113.5, 173.245.48.10"); got != "203.0.113.5" {
		t.Errorf("got %q, want 203.0.113.5 (spoof must be ignored)", got)
	}
}

// Sans Cloudflare : première entrée non approuvée en partant de la droite.
func TestRealIP_NoCF_ReturnsFirstUntrusted(t *testing.T) {
	trusted := mustParseCIDRs(t, "127.0.0.0/8", "172.16.0.0/12")
	cf := mustParseCIDRs(t, "173.245.48.0/20")
	if got := runRealIP(t, trusted, cf, "172.18.0.1:12345", "", "1.2.3.4, 203.0.113.7, 127.0.0.1"); got != "203.0.113.7" {
		t.Errorf("got %q, want 203.0.113.7", got)
	}
}

// Faux CF-Connecting-IP sans Cloudflare dans la chaîne : ignoré.
func TestRealIP_SpoofedCFHeader_Ignored(t *testing.T) {
	trusted := mustParseCIDRs(t, "127.0.0.0/8")
	cf := mustParseCIDRs(t, "173.245.48.0/20")
	if got := runRealIP(t, trusted, cf, "127.0.0.1:12345", "6.6.6.6", "203.0.113.7"); got != "203.0.113.7" {
		t.Errorf("got %q, want 203.0.113.7 (CF header must be ignored without CF in XFF)", got)
	}
}

// Le client envoie sa propre ligne X-Forwarded-For et le proxy ajoute la sienne
// au lieu de la compléter : seule la ligne du proxy (la dernière) fait foi.
func TestRealIP_MultipleXFFLines_LastLineWins(t *testing.T) {
	trusted := mustParseCIDRs(t, "127.0.0.0/8")
	if got := runRealIP(t, trusted, nil, "127.0.0.1:12345", "", "1.2.3.4", "203.0.113.7"); got != "203.0.113.7" {
		t.Errorf("got %q, want 203.0.113.7 (client-supplied first line must not win)", got)
	}
}

func TestRealIP_LoopbackHealthcheck(t *testing.T) {
	trusted := mustParseCIDRs(t, "127.0.0.0/8")
	if got := runRealIP(t, trusted, nil, "127.0.0.1:54321", ""); got != "127.0.0.1" {
		t.Errorf("got %q, want 127.0.0.1", got)
	}
}

// Connexion directe sans passer par le proxy : la source est le client, ses en-têtes sont ignorés.
func TestRealIP_DirectConnection_UntrustedSource(t *testing.T) {
	trusted := mustParseCIDRs(t, "127.0.0.0/8")
	cf := mustParseCIDRs(t, "173.245.48.0/20")
	if got := runRealIP(t, trusted, cf, "8.8.8.8:443", "6.6.6.6", "1.2.3.4"); got != "8.8.8.8" {
		t.Errorf("got %q, want 8.8.8.8 (untrusted source → that's the client)", got)
	}
}

func TestRealIP_EmptyTrustLists_NoOp(t *testing.T) {
	if got := runRealIP(t, nil, nil, "127.0.0.1:12345", "9.9.9.9", "1.2.3.4, 5.6.7.8"); got != "127.0.0.1" {
		t.Errorf("got %q, want 127.0.0.1 (no trust list → source IS client)", got)
	}
}

func TestRealIP_MalformedXFFEntry_Skipped(t *testing.T) {
	trusted := mustParseCIDRs(t, "127.0.0.0/8")
	cf := mustParseCIDRs(t, "173.245.48.0/20")
	if got := runRealIP(t, trusted, cf, "127.0.0.1:12345", "203.0.113.5", "not-an-ip, 203.0.113.5, 173.245.48.10"); got != "203.0.113.5" {
		t.Errorf("got %q, want 203.0.113.5", got)
	}
}

func TestRealIP_FullyInternalChain_FallsBackToRemoteAddr(t *testing.T) {
	trusted := mustParseCIDRs(t, "127.0.0.0/8", "172.16.0.0/12")
	if got := runRealIP(t, trusted, nil, "127.0.0.1:12345", "", "172.18.0.2, 127.0.0.1"); got != "127.0.0.1" {
		t.Errorf("got %q, want 127.0.0.1 (chain all trusted → fallback)", got)
	}
}

// Formats acceptés : liste brute (cloudflare.com/ips-v4) et fichier nginx.
func TestLoadCloudflareIPsFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cf.conf")
	content := `# Commentaire
geo $cf_allowed {
    default 0;
    173.245.48.0/20      1;
    103.21.244.0/22      1;
}
2400:cb00::/32
`
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	got, err := LoadCloudflareIPsFile(path)
	if err != nil {
		t.Fatalf("LoadCloudflareIPsFile: %v", err)
	}
	wants := []string{"173.245.48.0/20", "103.21.244.0/22", "2400:cb00::/32"}
	if len(got) != len(wants) {
		t.Fatalf("got %d CIDRs, want %d", len(got), len(wants))
	}
	for i, w := range wants {
		if got[i].String() != w {
			t.Errorf("CIDR[%d]: got %s, want %s", i, got[i], w)
		}
	}
}

func TestLoadCloudflareIPsFile_EmptyPath(t *testing.T) {
	got, err := LoadCloudflareIPsFile("")
	if err != nil || got != nil {
		t.Fatalf("got %v, %v ; want nil, nil", got, err)
	}
}

// CF-Connecting-IP qui n'est pas une adresse IP : ignoré.
func TestRealIP_InvalidCFHeader_FallsBackToRemoteAddr(t *testing.T) {
	trusted := mustParseCIDRs(t, "127.0.0.0/8")
	cf := mustParseCIDRs(t, "173.245.48.0/20")
	if got := runRealIP(t, trusted, cf, "127.0.0.1:12345", "n'importe-quoi-123", "203.0.113.5, 173.245.48.10"); got != "127.0.0.1" {
		t.Errorf("got %q, want 127.0.0.1 (invalid CF-Connecting-IP must be ignored)", got)
	}
}
