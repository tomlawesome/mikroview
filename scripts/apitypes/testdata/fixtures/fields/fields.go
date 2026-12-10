package fields

//apitype:export
type Opt struct {
	A       string   `json:"a,omitempty"`
	B       int      `json:"b,omitzero"`
	C       *string  `json:"c,omitempty"`
	D       *string  `json:"d"`
	E       []string `json:"e,omitempty"`
	Hidden  string   `json:"-"`
	hidden  string
	Plain   string
	Renamed string `json:"renamed_tag"`
}

//apitype:export
type Override struct {
	T1 []string `json:"t1" ts:"WanService[] | null"`
	T2 []string `json:"t2,omitempty" ts:"number"`
}
