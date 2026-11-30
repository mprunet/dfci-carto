package main

import (
	"bufio"
	"fmt"
	"net"
	"net/http"
	"os"
	"strings"
)

// ---------------------------------------------------------------------------
// RealIP — résolution de l'IP réelle du client, en ne faisant confiance qu'aux
// proxys déclarés (repris de Site-Backend, handlers/realip.go).
//
// Chaîne de confiance :
//
//   client → [Cloudflare] → reverse proxy → conteneur → API
//
//   - CF-Connecting-IP, posé par Cloudflare, contient le vrai client et n'est
//     pas falsifiable depuis l'extérieur (Cloudflare écrase celui du client).
//   - Chaque relais ajoute à X-Forwarded-For sans retirer les entrées
//     précédentes : l'entrée la plus à gauche peut être n'importe quelle valeur
//     posée par le client (= falsifiable).
//
// Le middleware :
//   1. Lit r.RemoteAddr.
//   2. Si RemoteAddr ∉ (proxys de confiance ∪ Cloudflare) → connexion directe
//      d'une source inconnue : c'est elle, le client.
//   3. Parcourt X-Forwarded-For de droite à gauche (« en remontant la chaîne ») :
//        - IP ∈ Cloudflare → Cloudflare est dans la chaîne, on prend CF-Connecting-IP
//        - IP ∈ proxys de confiance → relais interne connu, on continue
//        - sinon → première entrée non approuvée = le client
//   4. Chaîne entièrement interne → on garde RemoteAddr.
//
// Différence avec Site-Backend : toutes les lignes X-Forwarded-For sont lues
// (un relais peut ajouter sa propre ligne au lieu de compléter celle du client).
//
// L'IP résolue remplace r.RemoteAddr : les limites de requêtes l'utilisent.
// ---------------------------------------------------------------------------

const cfConnectingIPHeader = "Cf-Connecting-Ip" // forme http.CanonicalMIMEHeaderKey

// RealIPMiddleware remplace r.RemoteAddr par l'IP résolue du client.
// trusted = proxys internes (reverse proxy, loopback, réseau des conteneurs…).
// cf      = plages de sortie Cloudflare (fichier CLOUDFLARE_IPS_FILE).
// Listes vides → RemoteAddr est gardé tel quel (sans le port).
func RealIPMiddleware(trusted, cf []*net.IPNet) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if ip := resolveClientIP(r, trusted, cf); ip != "" {
				r.RemoteAddr = ip
			}
			next.ServeHTTP(w, r)
		})
	}
}

func resolveClientIP(r *http.Request, trusted, cf []*net.IPNet) string {
	srcStr, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		srcStr = r.RemoteAddr
	}
	srcIP := net.ParseIP(srcStr)
	if srcIP == nil {
		return ""
	}

	// Étape 2 : la source n'est pas un proxy connu → c'est le client.
	if !ipInAny(srcIP, trusted) && !ipInAny(srcIP, cf) {
		return srcStr
	}

	// Étape 3 : X-Forwarded-For de droite à gauche, toutes lignes confondues.
	if xff := strings.Join(r.Header.Values("X-Forwarded-For"), ","); xff != "" {
		parts := strings.Split(xff, ",")
		for i := len(parts) - 1; i >= 0; i-- {
			raw := strings.TrimSpace(parts[i])
			ip := net.ParseIP(raw)
			if ip == nil {
				continue
			}
			switch {
			case ipInAny(ip, cf):
				// Cloudflare est dans la chaîne : son CF-Connecting-IP fait foi.
				if cfIP := strings.TrimSpace(r.Header.Get(cfConnectingIPHeader)); net.ParseIP(cfIP) != nil {
					return cfIP
				}
				// Plage Cloudflare sans en-tête valide : inhabituel, on garde RemoteAddr.
				return srcStr
			case ipInAny(ip, trusted):
				// Relais interne connu : on continue de remonter.
				continue
			default:
				// Première entrée non approuvée = le client.
				return raw
			}
		}
	}

	// Étape 4 : chaîne entièrement interne, ou vide.
	return srcStr
}

func ipInAny(ip net.IP, ranges []*net.IPNet) bool {
	for _, n := range ranges {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}

// ParseCIDRList lit une liste de CIDR textuels. Les entrées vides sont ignorées ;
// erreur sur le premier CIDR mal formé.
func ParseCIDRList(cidrs []string) ([]*net.IPNet, error) {
	out := make([]*net.IPNet, 0, len(cidrs))
	for _, c := range cidrs {
		c = strings.TrimSpace(c)
		if c == "" {
			continue
		}
		_, n, err := net.ParseCIDR(c)
		if err != nil {
			return nil, fmt.Errorf("CIDR invalide %q: %w", c, err)
		}
		out = append(out, n)
	}
	return out, nil
}

// LoadCloudflareIPsFile lit une liste de plages Cloudflare : une CIDR en début
// de ligne (format de https://www.cloudflare.com/ips-v4 et ips-v6, ou fichier
// nginx cloudflare-ips.conf). Commentaires, directives et accolades sont ignorés.
//
// Renvoie (nil, nil) si path == "" (pas de détection Cloudflare).
func LoadCloudflareIPsFile(path string) ([]*net.IPNet, error) {
	if path == "" {
		return nil, nil
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, fmt.Errorf("ouverture de %s: %w", path, err)
	}
	defer f.Close()

	var out []*net.IPNet
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		tok := strings.Fields(line)[0]
		if !strings.Contains(tok, "/") {
			continue
		}
		_, n, err := net.ParseCIDR(tok)
		if err != nil {
			continue // directive parasite, ignorée
		}
		out = append(out, n)
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("lecture de %s: %w", path, err)
	}
	return out, nil
}
