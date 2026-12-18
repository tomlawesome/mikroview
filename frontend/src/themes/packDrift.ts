// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764, #1765 (contract section 1, drift): type-only. The installed pack is a ThemePack, and the app's MikroviewHost
// is what its install takes, so the pack's copy of the contract cannot drift from the app's without the type check
// failing. The one source file that imports the pack: since M4 the published package's own doors -- its descriptor
// (the default export of `@glass/mikroview`) and the host shape its testing door publishes. Left out of the type check
// without the pack (tsconfig.app.nopack.json). Leaves no code.

import type { MikroviewHost, ThemePack } from './pack'
import type installed from '@glass/mikroview'
import type { MikroviewHost as PackHost } from '@glass/mikroview/testing'

type Holds<T extends true> = T
type Installed = typeof installed

// the pack is a descriptor the registry can list
type PackIsThemePack = Holds<Installed extends ThemePack ? true : false>
// the host the app builds is one the pack's install accepts
type HostFitsInstall = Holds<MikroviewHost extends Parameters<Installed['install']>[0] ? true : false>
// and the host the app builds satisfies the shape the pack's testing door publishes. One way: that shape is written
// for a stand-in host, so it is looser than the app's in places (`unknown` where the app has a type) and the app's is
// the one that has to fit.
type HostSatisfiesPack = Holds<[MikroviewHost] extends [PackHost] ? true : false>
