package marshalptr

//apitype:export
type PtrWire struct{ N int }

func (*PtrWire) MarshalJSON() ([]byte, error) { return nil, nil }
