package as

// List is a set of strings with a hand-written wire form.
//
//apitype:as string[]
type List []string

func (l List) MarshalJSON() ([]byte, error) { return []byte("[]"), nil }

//apitype:as string
type Clock struct{ h, m int }

func (c *Clock) MarshalText() ([]byte, error) { return []byte("00:00"), nil }

//apitype:export
type Uses struct {
	L  List   `json:"l"`
	C  Clock  `json:"c"`
	PC *Clock `json:"pc"`
}
