// SPDX-License-Identifier: AGPL-3.0-only

package api

import "net/http"

// configUpgradeSetting is one MissingSetting (internal/config), reshaped
// for JSON -- key names of this package's own choosing rather than
// config.MissingSetting's exported Go field names leaking straight
// through.
//
//apitype:export ConfigUpgradeSetting
type configUpgradeSetting struct {
	Key string `json:"key"`
	// Block is the ready-to-paste YAML -- comment lines and all,
	// already "#"-commented -- for this one setting, verbatim from
	// deploy/config.example.yaml. See config.MissingSetting.
	Block string `json:"block"`
	// Name is every key Block introduces ("ruleNames · hostNames"); Key
	// alone everywhere else.
	Name string `json:"name"`
	// Description, Default, Group and Reference are the setting's brief
	// for the pick-from-a-list panel (#1587), from the one source
	// config.MissingSetting carries. Reference is a heading anchor in
	// docs/configuration.md, "" when the setting has no entry of its own.
	Description string `json:"description"`
	Default     string `json:"default"`
	Group       string `json:"group"`
	Reference   string `json:"reference"`
}

// configUpgradeResponse is what Settings ▸ Upgrade renders.
//
//apitype:export ConfigUpgradeResponse
type configUpgradeResponse struct {
	// Version is this build's own version string.
	Version  string                 `json:"version"`
	Settings []configUpgradeSetting `json:"settings"`
}

// handleConfigUpgrade serves the setup wizard's paste-block treatment
// (#1218), applied to whatever this build understands that the running
// config does not set.
//
// Admin-only, matching every other setup/config write and read this
// section gates the same way (config key names and filesystem paths are
// the same infrastructure-map disclosure GET /api/config/problems is
// admin-gated for).
func (s *Server) handleConfigUpgrade(w http.ResponseWriter, r *http.Request) {
	if !requireAdmin(w, r) {
		return
	}
	writeJSON(w, http.StatusOK, s.configUpgradeResponse())
}

func (s *Server) configUpgradeResponse() configUpgradeResponse {
	settings := make([]configUpgradeSetting, 0, len(s.ConfigUpgradeSettings))
	for _, m := range s.ConfigUpgradeSettings {
		settings = append(settings, configUpgradeSetting{
			Key: m.Key, Block: m.Block, Name: m.Name, Description: m.Description,
			Default: m.Default, Group: m.Group, Reference: m.Reference,
		})
	}
	return configUpgradeResponse{Version: s.Version, Settings: settings}
}
