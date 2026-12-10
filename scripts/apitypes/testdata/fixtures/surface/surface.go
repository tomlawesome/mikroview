package surface

// deviceView is one row of the device list.
//
//apitype:export Device
type deviceView struct {
	ID  string `json:"id"`
	Ref Ref    `json:"ref"`
}

//apitype:export
type plain struct {
	N int `json:"n"`
}

// Ref is reachable only through Device.
type Ref struct {
	V string `json:"v"`
}

// Hidden is on no surface and referenced by nothing.
type Hidden struct {
	Secret string `json:"secret"`
}
