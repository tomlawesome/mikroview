package golden

import "time"

// Item is one thing.
//
//apitype:export
type Item struct {
	// ID is the key.
	ID    string    `json:"id"`
	Count int       `json:"count,omitempty"`
	Tags  []string  `json:"tags"`
	Next  *Item     `json:"next"`
	State State     `json:"state"`
	At    time.Time `json:"at"`
}

type State string

const (
	StateOn  State = "on"
	StateOff State = "off"
)
