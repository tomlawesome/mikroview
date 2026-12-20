// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"sort"

	"github.com/tomlawesome/mikroview/internal/acctimage"
	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/retention"
)

// accountBackgroundBundle is the account background images' envelope entry (#1684
// ruling 1.4): {"records":{"<account id>":{"v":1,"jpeg":"..."}}}, each
// record unsealed as every store's document is in the envelope. Carried
// beside the router-backup vault rather than in backedUpStores, for the
// same reason: it is a directory of many records, not one document.
type accountBackgroundBundle struct {
	Records map[string]json.RawMessage `json:"records"`
}

// readAccountBackgroundBundle reads every record in dir for -backup. A record that is
// damaged or unreadable is skipped with a warning naming its account: a
// damaged decoration must not block the backup that carries the
// accounts. It returns nil when there is nothing to carry, and how many
// records were skipped.
func readAccountBackgroundBundle(ctx context.Context, dir string, key *retention.Key, logger *slog.Logger) ([]byte, int, error) {
	if dir == "" || key == nil {
		// No key: the server never wrote an image to disk (memory-only).
		return nil, 0, nil
	}
	c := persist.SealedDirCollection(dir, accountBackgroundsStore, key)
	keys, err := c.Keys(ctx)
	if err != nil {
		return nil, 0, fmt.Errorf("listing the account background images in %s: %w", dir, err)
	}
	sort.Strings(keys)
	bundle := accountBackgroundBundle{Records: map[string]json.RawMessage{}}
	skipped := 0
	for _, id := range keys {
		raw, err := c.Load(ctx, id, acctimage.MaxRecordBytes)
		if err == nil {
			_, err = acctimage.DecodeRecord(raw)
		}
		if err != nil {
			logger.Warn(fmt.Sprintf("the account background image of account %s is damaged or unreadable and is "+
				"left out of this backup (%v); its file is left as it is", id, err))
			skipped++
			continue
		}
		bundle.Records[id] = raw
	}
	if len(bundle.Records) == 0 {
		return nil, skipped, nil
	}
	encoded, err := json.Marshal(bundle)
	if err != nil {
		return nil, skipped, fmt.Errorf("encoding the account background images for the backup: %w", err)
	}
	return encoded, skipped, nil
}

// validateAccountBackgroundBundle checks a restore's background entry record by record, in
// the validate-before-anything-is-touched pass: the key pattern (the
// path-traversal guard), the size, that it parses as a version-1 record
// holding a JPEG. A bad record is dropped with a warning quoting its key
// and the restore goes on; an entry that does not parse at all is an
// error, and nothing has been changed.
func validateAccountBackgroundBundle(raw []byte, logger *slog.Logger) (map[string][]byte, error) {
	var bundle accountBackgroundBundle
	if err := json.Unmarshal(raw, &bundle); err != nil {
		return nil, fmt.Errorf("the backup's account background images (store %q) do not parse: %v", accountBackgroundsStore, err)
	}
	ids := make([]string, 0, len(bundle.Records))
	for id := range bundle.Records {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	out := map[string][]byte{}
	for _, id := range ids {
		rec := bundle.Records[id]
		var why string
		switch {
		case !persist.ValidCollectionKey(id):
			why = "it is not an account id"
		case len(rec) > acctimage.MaxRecordBytes:
			why = "it is over the size limit"
		default:
			if _, err := acctimage.DecodeRecord(rec); err != nil {
				why = "it is not a stored image"
			}
		}
		if why != "" {
			logger.Warn(fmt.Sprintf("the backup's account background image record %q is dropped: %s; "+
				"the rest of the restore goes on", id, why))
			continue
		}
		out[id] = rec
	}
	return out, nil
}

// accountDirHasRecords reports whether dir holds anything but the
// collection's lock file: such an account-backgrounds/ is existing state for
// -restore's -force check. The lock file is left by any write or listing
// and is not state. It reads only until it finds one other entry.
func accountDirHasRecords(dir string) bool {
	f, err := os.Open(dir) // #nosec G304 -- the configured account-backgrounds directory.
	if err != nil {
		return false
	}
	defer func() { _ = f.Close() }() // read-only directory handle: a close error loses nothing
	for {
		entries, err := f.ReadDir(16)
		for _, e := range entries {
			if e.Name() != ".lock" {
				return true
			}
		}
		if err != nil || len(entries) == 0 {
			return false
		}
	}
}

// writeAccountBackgroundBundle writes the validated records sealed through the
// collection. It adds and overwrites only, never removes, as the vault
// restore does (writeVaultBundle): an image the backup lacks -- one it
// skipped as damaged, which ruling 2 leaves where it is, or one of an
// account it does not know -- stays on disk.
func writeAccountBackgroundBundle(ctx context.Context, dir string, key *retention.Key, records map[string][]byte) error {
	c := persist.SealedDirCollection(dir, accountBackgroundsStore, key)
	for id, rec := range records {
		if err := c.Put(ctx, id, rec); err != nil {
			return fmt.Errorf("writing the account background image of account %s: %w", id, err)
		}
	}
	return nil
}
