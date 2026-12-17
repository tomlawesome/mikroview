package mapping

import (
	"encoding/json"
	"net/netip"
	"time"
)

type Colour string

const (
	Red  Colour = "red"
	Blue Colour = "blue"
)

type Inner struct {
	V string `json:"v"`
}

//apitype:export
type Basics struct {
	S      string             `json:"s"`
	B      bool               `json:"b"`
	I      int                `json:"i"`
	I8     int8               `json:"i8"`
	U64    uint64             `json:"u64"`
	F32    float32            `json:"f32"`
	F64    float64            `json:"f64"`
	When   time.Time          `json:"when"`
	Dur    time.Duration      `json:"dur"`
	Number json.Number        `json:"number"`
	Data   []byte             `json:"data"`
	Raw    json.RawMessage    `json:"raw"`
	Any    any                `json:"any"`
	Addr   netip.Addr         `json:"addr"`
	Pfx    netip.Prefix       `json:"pfx"`
	List   []string           `json:"list"`
	Arr    [3]int             `json:"arr"`
	Objs   []Inner            `json:"objs"`
	Str    map[string]int     `json:"str"`
	Num    map[int]string     `json:"num"`
	ByCol  map[Colour]int     `json:"byCol"`
	Nested map[string][]Inner `json:"nested"`
	Ptr    *string            `json:"ptr"`
	PtrObj *Inner             `json:"ptrObj"`
	Col    Colour             `json:"col"`
	Anon   struct {
		X int `json:"x"`
	} `json:"anon"`
}
