package main

import (
	"sync"
	"time"
)

// Limiter est un seau à jetons par clé (adresse IP) : burst jetons au
// maximum, rechargés au rythme de burst par période.
type Limiter struct {
	mu      sync.Mutex
	burst   float64
	perSec  float64
	buckets map[string]*bucket
	now     func() time.Time
}

type bucket struct {
	tokens float64
	last   time.Time
}

func NewLimiter(burst int, period time.Duration) *Limiter {
	return &Limiter{
		burst:   float64(burst),
		perSec:  float64(burst) / period.Seconds(),
		buckets: make(map[string]*bucket),
		now:     time.Now,
	}
}

// refill met le seau à jour et le renvoie ; à appeler sous verrou.
func (l *Limiter) refill(key string) *bucket {
	now := l.now()
	b, ok := l.buckets[key]
	if !ok {
		b = &bucket{tokens: l.burst, last: now}
		l.buckets[key] = b
	}
	b.tokens = min(l.burst, b.tokens+now.Sub(b.last).Seconds()*l.perSec)
	b.last = now
	return b
}

// Allow consomme un jeton s'il en reste.
func (l *Limiter) Allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	b := l.refill(key)
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// Refund rend un jeton consommé par Allow (quand une autre limite refuse ensuite).
func (l *Limiter) Refund(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	b := l.refill(key)
	b.tokens = min(l.burst, b.tokens+1)
}

// Purge oublie les clés dont le seau est de nouveau plein.
func (l *Limiter) Purge() {
	l.mu.Lock()
	defer l.mu.Unlock()
	for key := range l.buckets {
		if l.refill(key).tokens >= l.burst {
			delete(l.buckets, key)
		}
	}
}
