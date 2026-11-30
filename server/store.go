package main

import (
	"errors"
	"sync"
	"time"
)

// Vehicle est la dernière position signalée par un véhicule.
type Vehicle struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Lat       float64   `json:"lat"`
	Lng       float64   `json:"lng"`
	Accuracy  float64   `json:"accuracy"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// BBox filtre les véhicules visibles à l'écran (degrés WGS84).
type BBox struct {
	MinLng, MinLat, MaxLng, MaxLat float64
}

func (b BBox) Contains(lat, lng float64) bool {
	return lat >= b.MinLat && lat <= b.MaxLat && lng >= b.MinLng && lng <= b.MaxLng
}

var (
	ErrTooManyGroups   = errors.New("trop de groupes actifs")
	ErrTooManyVehicles = errors.New("trop de véhicules dans ce groupe")
)

// Store garde en mémoire les véhicules signalés depuis moins de ttl.
// Rien n'est écrit sur disque : un redémarrage efface tout, ce qui est
// acceptable puisque chaque appli se re-signale toutes les minutes.
type Store struct {
	mu          sync.Mutex
	groups      map[string]map[string]Vehicle
	ttl         time.Duration
	maxGroups   int
	maxVehicles int
	now         func() time.Time
}

func NewStore(ttl time.Duration, maxGroups, maxVehicles int) *Store {
	return &Store{
		groups:      make(map[string]map[string]Vehicle),
		ttl:         ttl,
		maxGroups:   maxGroups,
		maxVehicles: maxVehicles,
		now:         time.Now,
	}
}

func (s *Store) Put(group string, v Vehicle) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	vehicles, ok := s.groups[group]
	if !ok {
		if len(s.groups) >= s.maxGroups {
			return ErrTooManyGroups
		}
		vehicles = make(map[string]Vehicle)
		s.groups[group] = vehicles
	}
	if _, exists := vehicles[v.ID]; !exists && len(vehicles) >= s.maxVehicles {
		return ErrTooManyVehicles
	}
	v.UpdatedAt = s.now().UTC()
	vehicles[v.ID] = v
	return nil
}

func (s *Store) Delete(group, id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if vehicles, ok := s.groups[group]; ok {
		delete(vehicles, id)
		if len(vehicles) == 0 {
			delete(s.groups, group)
		}
	}
}

// List renvoie les véhicules non expirés du groupe, filtrés par bbox si fournie.
func (s *Store) List(group string, bbox *BBox) []Vehicle {
	s.mu.Lock()
	defer s.mu.Unlock()
	limit := s.now().Add(-s.ttl)
	out := []Vehicle{}
	for _, v := range s.groups[group] {
		if v.UpdatedAt.Before(limit) {
			continue
		}
		if bbox != nil && !bbox.Contains(v.Lat, v.Lng) {
			continue
		}
		out = append(out, v)
	}
	return out
}

// Purge supprime les véhicules expirés et les groupes vides.
func (s *Store) Purge() {
	s.mu.Lock()
	defer s.mu.Unlock()
	limit := s.now().Add(-s.ttl)
	for group, vehicles := range s.groups {
		for id, v := range vehicles {
			if v.UpdatedAt.Before(limit) {
				delete(vehicles, id)
			}
		}
		if len(vehicles) == 0 {
			delete(s.groups, group)
		}
	}
}
