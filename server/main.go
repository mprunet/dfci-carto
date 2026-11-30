// Serveur de signalement des véhicules DFCI Carto.
//
// Chaque appli envoie sa position toutes les minutes ; un véhicule qui ne
// s'est pas signalé depuis 15 minutes disparaît. Les véhicules sont
// regroupés par code de groupe : on ne voit que ceux de son groupe.
package main

import (
	"context"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func main() {
	addr := flag.String("addr", envOr("ADDR", ":8080"), "adresse d'écoute")
	origin := flag.String("origin", envOr("ALLOWED_ORIGIN", "*"), "valeur de Access-Control-Allow-Origin")
	ttl := flag.Duration("ttl", 15*time.Minute, "durée de conservation d'un signalement")
	welcome := flag.String("welcome", envOr("WELCOME_MESSAGE", "Service offert par Safe Pic Technologies"),
		"message de l'écran de démarrage (vide : aucun message)")
	flag.Parse()

	store := NewStore(*ttl, 10000, 500)
	api := &API{store: store, allowedOrigin: *origin, welcome: *welcome}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() {
		t := time.NewTicker(time.Minute)
		defer t.Stop()
		for {
			select {
			case <-t.C:
				store.Purge()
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
