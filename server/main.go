// Serveur de signalement des véhicules DFCI Carto.
//
// Chaque appli envoie sa position toutes les minutes ; un véhicule qui ne
// s'est pas signalé depuis 15 minutes disparaît. Les véhicules sont
// regroupés par code de groupe (8 lettres) : on ne voit que ceux de son groupe
// à moins de 20 km, et seulement en se signalant soi-même.
// Chaque véhicule s'authentifie par un jeton secret ; les autres ne voient
// qu'un identifiant public qui en est dérivé.
package main

import (
	"context"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

func main() {
	addr := flag.String("addr", envOr("ADDR", ":8080"), "adresse d'écoute")
	origins := flag.String("origins", envOr("ALLOWED_ORIGINS", "*"),
		"origines autorisées (CORS), séparées par des virgules, ex. https://m.dfci-carto.fr,https://localhost,capacitor://localhost")
	ttl := flag.Duration("ttl", 15*time.Minute, "durée de conservation d'un signalement")
	welcome := flag.String("welcome", envOr("WELCOME_MESSAGE", "Service offert par Safe Pic Technologies"),
		"message de l'écran de démarrage (vide : aucun message)")
	trustedList := flag.String("trusted-proxies", envOr("TRUSTED_PROXIES", ""),
		"proxys de confiance (CIDR séparés par des virgules) dont on lit X-Forwarded-For, ex. 127.0.0.0/8,172.16.0.0/12")
	cfFile := flag.String("cloudflare-ips-file", envOr("CLOUDFLARE_IPS_FILE", ""),
		"fichier des plages Cloudflare, si Cloudflare est devant le serveur (CF-Connecting-IP)")
	flag.Parse()

	trusted, err := ParseCIDRList(strings.Split(*trustedList, ","))
	if err != nil {
		log.Fatalf("trusted-proxies: %v", err)
	}
	cfRanges, err := LoadCloudflareIPsFile(*cfFile)
	if err != nil {
		log.Fatalf("cloudflare-ips-file: %v", err)
	}
	if len(trusted) == 0 && len(cfRanges) == 0 {
		log.Printf("ATTENTION : aucun proxy de confiance — derrière un reverse proxy, tous les clients partageront la même IP pour les limites de requêtes")
	}

	// 50 000 véhicules au plus (quelques dizaines de Mo), 1 000 par groupe
	store := NewStore(*ttl, 50_000, 1000)
	limits := Limits{
		Requests:     NewLimiter(300, time.Minute),
		GroupChanges: NewLimiter(10, time.Hour),
	}
	api := &API{store: store, limits: limits, allowedOrigins: strings.Split(*origins, ","), journal: log.New(os.Stdout, "", log.LstdFlags|log.LUTC), trustedProxies: trusted, cloudflare: cfRanges, welcome: *welcome}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() {
		t := time.NewTicker(time.Minute)
		defer t.Stop()
		stats := time.NewTicker(5 * time.Minute)
		defer stats.Stop()
		for {
			select {
			case <-stats.C:
				api.LogStats()
			case <-t.C:
				store.Purge()
				for _, l := range []*Limiter{limits.Requests, limits.GroupChanges} {
					l.Purge()
				}
			case <-ctx.Done():
				return
			}
		}
	}()

	srv := &http.Server{
		Addr:              *addr,
		Handler:           api.Routes(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
	}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		srv.Shutdown(shutdown)
	}()

	log.Printf("DFCI Carto API sur %s (conservation %s)", *addr, *ttl)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
