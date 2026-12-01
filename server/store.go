package main

import (
	"errors"
	"math"
	"sync"
	"time"
)

// Vehicle est la dernière position signalée par un véhicule. ID est son
// identifiant public, dérivé du jeton secret que seul le véhicule connaît.
type Vehicle struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Lat       float64   `json:"lat"`
	Lng       float64   `json:"lng"`
	Accuracy  float64   `json:"accuracy"`
	UpdatedAt time.Time `json:"updatedAt"`
	// Left : le véhicule a quitté le groupe, ou s'est éloigné à plus de 20 km de
	// celui qui regarde ; il reste affiché « parti » pendant leaveDelay.
	Left bool `json:"left,omitempty"`
	// expires : fin de visibilité (dernier signalement + ttl, ou départ + leaveDelay).
	expires time.Time
	// trail : positions quittées depuis moins de leaveDelay.
	trail []trailPoint
}

type trailPoint struct {
	lat, lng float64
	until    time.Time
}

var (
	ErrServerFull      = errors.New("serveur saturé, réessayez plus tard")
	ErrTooManyVehicles = errors.New("trop de véhicules dans ce groupe")
	// ErrGroupQuota : l'IP a déjà créé le nombre maximal de groupes encore actifs.
	ErrGroupQuota = errors.New("trop de groupes créés depuis cette adresse")
)

// Store garde en mémoire les véhicules signalés depuis moins de ttl.
// Un véhicule appartient à un seul groupe à la fois. Quand il le quitte (code
// vide ou changement de groupe), ou quand il s'éloigne brusquement, il reste
// affiché « parti » pendant leaveDelay pour les véhicules qui étaient autour de
// lui : on ne peut pas s'approcher, lire la liste et repartir sans être vu. La
// position n'est mise à jour qu'une fois par minInterval, ce qui empêche de
// sauter de position en rafale.
//
// Quota de groupes : chaque groupe est attribué à l'IP qui l'a créé, qui ne peut
// avoir plus de maxGroupsPerIP groupes vivants. Un camion démarre seul dans son
// groupe ; quand il rejoint un groupe existant (code entendu à la radio), son
// groupe de départ se vide et la place est rendue à l'IP.
//
// Rien n'est écrit sur disque : un redémarrage efface tout, ce qui est
// acceptable puisque chaque appli se re-signale toutes les minutes.
type Store struct {
	mu      sync.Mutex
	groups  map[string]map[string]Vehicle
	groupOf map[string]string // identifiant public -> groupe courant
	creator map[string]string // groupe -> IP qui l'a créé
	created map[string]int    // IP -> nombre de groupes vivants créés
	// total : nombre d'entrées dans tous les groupes (y compris véhicules partis encore visibles).
	total          int
	ttl            time.Duration
	leaveDelay     time.Duration
	minInterval    time.Duration
	maxTotal       int
	maxPerGroup    int
	maxGroupsPerIP int
	// radius : distance maximale (m) entre un véhicule et ceux qu'il voit.
	radius float64
	now    func() time.Time
}

const (
	// DefaultRadius : un véhicule ne voit que ceux de son groupe à moins de 20 km.
	DefaultRadius = 20_000
	// DefaultLeaveDelay : un véhicule qui quitte un groupe y reste visible 2 minutes.
	DefaultLeaveDelay = 2 * time.Minute
	// DefaultGroupsPerIP : groupes vivants qu'une IP peut avoir créés (un par camion au départ).
	DefaultGroupsPerIP = 200
	// DefaultMinInterval : la position d'un véhicule est mise à jour au plus toutes les 20 secondes.
	DefaultMinInterval = 20 * time.Second
	// maxTrail : positions quittées retenues par véhicule (au plus 6 en 2 minutes à 20 s d'intervalle).
	maxTrail = 8
)

// NewStore : maxTotal borne la mémoire (tous groupes confondus), maxPerGroup la taille d'un groupe.
func NewStore(ttl time.Duration, maxTotal, maxPerGroup int) *Store {
	return &Store{
		groups:         make(map[string]map[string]Vehicle),
		groupOf:        make(map[string]string),
		creator:        make(map[string]string),
		created:        make(map[string]int),
		ttl:            ttl,
		leaveDelay:     DefaultLeaveDelay,
		minInterval:    DefaultMinInterval,
		maxTotal:       maxTotal,
		maxPerGroup:    maxPerGroup,
		maxGroupsPerIP: DefaultGroupsPerIP,
		radius:         DefaultRadius,
		now:            time.Now,
	}
}

// GroupOf renvoie le groupe courant du véhicule ("" s'il n'en a pas).
func (s *Store) GroupOf(id string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.groupOf[id]
}

// Signal enregistre la position du véhicule dans le groupe (en le faisant
// quitter son groupe précédent s'il en change) et renvoie les autres véhicules
// visibles du groupe situés à moins de s.radius de sa position enregistrée.
// ip : adresse du client, à qui est attribué le groupe s'il est créé.
func (s *Store) Signal(group string, v Vehicle, ip string) ([]Vehicle, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	vehicles := s.groups[group]
	if vehicles == nil && s.created[ip] >= s.maxGroupsPerIP {
		return nil, ErrGroupQuota
	}
	if _, present := vehicles[v.ID]; !present {
		if len(vehicles) >= s.maxPerGroup {
			return nil, ErrTooManyVehicles
		}
		if s.total >= s.maxTotal {
			return nil, ErrServerFull
		}
	}
	if previous, ok := s.groupOf[v.ID]; ok && previous != group {
		s.leave(previous, v.ID, now)
	}
	if vehicles == nil {
		vehicles = make(map[string]Vehicle)
		s.groups[group] = vehicles
		s.creator[group] = ip
		s.created[ip]++
	}
	prev, present := vehicles[v.ID]
	switch {
	case present && !prev.Left && now.Sub(prev.UpdatedAt) < s.minInterval:
		// Trop tôt : la position enregistrée est gardée, seule la liste est renvoyée
		v = prev
	default:
		if !present {
			s.total++
		} else {
			v.trail = pruneTrail(prev.trail, now)
			if prev.Lat != v.Lat || prev.Lng != v.Lng {
				v.trail = append(v.trail, trailPoint{prev.Lat, prev.Lng, now.Add(s.leaveDelay)})
				if len(v.trail) > maxTrail {
					v.trail = v.trail[len(v.trail)-maxTrail:]
				}
			}
		}
		v.UpdatedAt = now.UTC()
		v.expires = now.Add(s.ttl)
		v.Left = false
		vehicles[v.ID] = v
	}
	s.groupOf[v.ID] = group

	others := []Vehicle{}
	for id, o := range vehicles {
		if id == v.ID || !now.Before(o.expires) {
			continue
		}
		if seen, ok := s.seenFrom(o, v.Lat, v.Lng, now); ok {
			others = append(others, seen)
		}
	}
	return others, nil
}

// seenFrom renvoie le véhicule tel que le voit quelqu'un placé en (lat, lng) :
// à sa position actuelle s'il est dans le rayon, sinon « parti » à sa dernière
// position quittée depuis moins de leaveDelay qui était dans le rayon.
func (s *Store) seenFrom(o Vehicle, lat, lng float64, now time.Time) (Vehicle, bool) {
	trail := o.trail
	o.trail = nil
	if distance(lat, lng, o.Lat, o.Lng) <= s.radius {
		return o, true
	}
	for i := len(trail) - 1; i >= 0; i-- {
		p := trail[i]
		if now.Before(p.until) && distance(lat, lng, p.lat, p.lng) <= s.radius {
			o.Lat, o.Lng, o.Left = p.lat, p.lng, true
			return o, true
		}
	}
	return Vehicle{}, false
}

// pruneTrail retire les positions quittées depuis plus de leaveDelay.
func pruneTrail(trail []trailPoint, now time.Time) []trailPoint {
	kept := trail[:0:0]
	for _, p := range trail {
		if now.Before(p.until) {
			kept = append(kept, p)
		}
	}
	return kept
}

// Stats renvoie le nombre de véhicules actifs (signalés, ni partis ni expirés) et de
// groupes qui en comptent au moins un.
func (s *Store) Stats() (vehicles, groups int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	for _, members := range s.groups {
		active := 0
		for _, v := range members {
			if !v.Left && now.Before(v.expires) {
				active++
			}
		}
		vehicles += active
		if active > 0 {
			groups++
		}
	}
	return vehicles, groups
}

// Leave : le véhicule quitte son groupe courant (il y reste visible leaveDelay).
func (s *Store) Leave(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if group, ok := s.groupOf[id]; ok {
		s.leave(group, id, s.now())
		delete(s.groupOf, id)
	}
}

// leave raccourcit la visibilité du véhicule dans le groupe à leaveDelay ; à appeler sous verrou.
func (s *Store) leave(group, id string, now time.Time) {
	if v, ok := s.groups[group][id]; ok {
		v.Left = true
		if end := now.Add(s.leaveDelay); end.Before(v.expires) {
			v.expires = end
		}
		s.groups[group][id] = v
	}
}

// Purge supprime les véhicules expirés et les groupes vides.
func (s *Store) Purge() {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	for group, vehicles := range s.groups {
		for id, v := range vehicles {
			if !now.Before(v.expires) {
				delete(vehicles, id)
				s.total--
				if s.groupOf[id] == group {
					delete(s.groupOf, id)
				}
			}
		}
		if len(vehicles) == 0 {
			s.dropGroup(group)
		}
	}
}

// dropGroup supprime un groupe vide et rend sa place à l'IP qui l'a créé ; à appeler sous verrou.
func (s *Store) dropGroup(group string) {
	delete(s.groups, group)
	if ip, ok := s.creator[group]; ok {
		delete(s.creator, group)
		if s.created[ip]--; s.created[ip] <= 0 {
			delete(s.created, ip)
		}
	}
}

// distance renvoie la distance en mètres entre deux points WGS84 (haversine).
func distance(lat1, lng1, lat2, lng2 float64) float64 {
	const earthRadius = 6_371_000
	rad := math.Pi / 180
	dLat, dLng := (lat2-lat1)*rad, (lng2-lng1)*rad
	h := math.Sin(dLat/2)*math.Sin(dLat/2) + math.Cos(lat1*rad)*math.Cos(lat2*rad)*math.Sin(dLng/2)*math.Sin(dLng/2)
	return 2 * earthRadius * math.Asin(math.Sqrt(min(1, h)))
}
