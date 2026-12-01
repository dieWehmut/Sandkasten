# Remote branch cleanup — 2026-12-01

The `origin` remote carried 79 branches. 66 were feature branches whose commits
are ancestors of `main`; ten more were the pre-`apps/` WebUI branches whose
patches live in `main` under the moved paths (verified with `git cherry main
<branch>` reporting only `-` entries and by checking that every file they
touched exists under `apps/web/`). Both groups were deleted.

Deleted branches are recoverable at the commits below:

| Branch | Commit | Reason |
| --- | --- | --- |
| `backup/ui-fidelity-pushed` | `13c6ab090c1d1eb70ca1b27d0d610da18d9b8ca1` | ancestor of main |
| `docs/apps-layout-plan` | `8bf7ac752f891ff3512011d69b3b45e9e1ff6cff` | ancestor of main |
| `docs/webui-shell-updates` | `58e129852fc8dfca67b79035df3ccbc5a3654865` | ancestor of main |
| `feat/android-mobile-remote` | `7ef80b2e5ebda28da23176b4b3183526718a0675` | ancestor of main |
| `feat/apps-cli` | `d35854d937426ca02dd79a00f778eef039732558` | ancestor of main |
| `feat/apps-desktop` | `069da9cacd7b7435b3f760e05ada41051caad561` | ancestor of main |
| `feat/apps-integration` | `5dea301325ae51217624431b5afb90559bdf5e4b` | ancestor of main |
| `feat/apps-web-migration` | `5a43162c6d09ed6377e7bd5b47e68e3ed102726a` | ancestor of main |
| `feat/codex-chrome-integration` | `5ebe7f88e7a339b26468e4486af0e18ea492ebdb` | ancestor of main |
| `feat/codex-desktop-titlebar` | `aaacac35a45979f933ee6a13c7498a95eb77f880` | ancestor of main |
| `feat/codex-desktop-tray` | `12eabec3c17a998fc21dd2dffcf2d3fce3497330` | ancestor of main |
| `feat/codex-soft-palette` | `0cedf6b2c95219f32525ac1aaa58373523dc6bca` | ancestor of main |
| `feat/desktop-app-icon` | `bfbf5f5a265f57805741199ff898e3d65d37600a` | ancestor of main |
| `feat/desktop-installer` | `a99cb4dd15565d8f1cdc22846f180d1d2872d000` | ancestor of main |
| `feat/desktop-isolated-runner` | `bc7db1b6fed9ba212f7402dfebe8d54f6bab6699` | ancestor of main |
| `feat/desktop-refinement-integration` | `75fdfbec051c84a1bca1694e319ce2807c920b37` | ancestor of main |
| `feat/desktop-terminal-host` | `584ee5ffbbab953db5fc76dfc90e44ca6c09c2b6` | ancestor of main |
| `feat/desktop-terminal-ui` | `15083924a9e2531f5fde51978a644b1f2137853a` | ancestor of main |
| `feat/desktop-tray-settings-clean` | `ae0d440ebb491b27c0e279743270f7f2593e3b88` | ancestor of main |
| `feat/desktop-welcome-refinement` | `8b7329937cb171d3b1bb7ecdef27f145312a9a36` | ancestor of main |
| `feat/explorer-inline-create` | `8c3d4656e3f2ceb10dff037af222083250ec310a` | ancestor of main |
| `feat/remote-explorer` | `f8641a09c5bd4e09809d8daa9053d9bdc93903f7` | ancestor of main |
| `feat/resource-explorer` | `38b9eacd3989ad54d2f9e6a69fcb8292dc334d0b` | ancestor of main |
| `feat/resource-sidebar-integration` | `8e2123653374d738dcd5652c7bb91b7e729946c3` | ancestor of main |
| `feat/sidebar-resource-views` | `0763ea7505bf0ee5710d55a5b8ad3ea91d279b5d` | ancestor of main |
| `feat/source-control` | `18da47fdb6301cde352c003ff9ca70b7eff3a1d0` | ancestor of main |
| `feat/source-control-graph` | `b7441bf5729dc30d271adab6d1f45ba74e9d57e6` | ancestor of main |
| `feat/vscode-command-center` | `f3aacc8045db2240504c56fdb189627745791f10` | ancestor of main |
| `feat/vscode-fidelity-linux-installer` | `3eb757681237a782032172c92b710c61e3a7fc2c` | ancestor of main |
| `feat/vscode-icons` | `06eeb260a6c4a0de4f03c0de4db869cf8ba9c0ce` | ancestor of main |
| `feat/vscode-release-sync` | `fec8926fd3d612e073e0691855026be87666c97b` | ancestor of main |
| `feat/vscode-settings` | `ac0e367063449327c8bc5d381c70dce8a97dafcc` | ancestor of main |
| `feat/vscode-shell-integration` | `ff4d7a325e78a07ef7cb9bfcb7986fb4194de98b` | ancestor of main |
| `feat/vue-webui-browser-smoke` | `112f375d41e9ab5c6ea29fe0330ac409f139e3f0` | ancestor of main |
| `feat/vue-webui-color-scheme-core` | `2e3f8dfb42f17f5924f1fde9cf4a5105b88de7f9` | ancestor of main |
| `feat/vue-webui-color-scheme-dist` | `338ac550f9ea301f3dd5e5014f495ce5a1c6231b` | ancestor of main |
| `feat/vue-webui-color-scheme-docs` | `91e4fb82bb3528d9bf2899037bbec51e3e5df202` | ancestor of main |
| `feat/vue-webui-color-scheme-picker` | `23786bf0f979287893c4b8941e2778660957e79d` | ancestor of main |
| `feat/vue-webui-green-theme` | `0fac72d5373b3e3c6241d76c8efd1ebb865418ac` | patch-equivalent |
| `feat/vue-webui-header-locale` | `45ad4ef6493d1cbfc6c810baa1fae5b9677bd04c` | patch-equivalent |
| `feat/vue-webui-installer-docs` | `35ee6f5143be07081468b435aa2ad71dab77215a` | ancestor of main |
| `feat/vue-webui-locale-core` | `f1d51b3cc187b89594d0819591a5e6bc158c49d5` | patch-equivalent |
| `feat/vue-webui-nexus-integration` | `35e2d8d562cc7b027171cfab11db814dbba13a9b` | ancestor of main |
| `feat/vue-webui-pages-build` | `2ae028428803067be33989e8bd532ded31b12565` | ancestor of main |
| `feat/vue-webui-redesign` | `edb4ca082a3a5c543a4222033c174b4559b6c958` | ancestor of main |
| `feat/vue-webui-redesign-impl` | `876a28db8f766335c27dca6ea64d1217489a99a5` | ancestor of main |
| `feat/vue-webui-setup-guide-core` | `717319b8f606e9f550db740b254bc6a17e0e8653` | patch-equivalent |
| `feat/vue-webui-setup-locale` | `8dd23b5d24205f5303a2b34982f6d8c1d664d756` | ancestor of main |
| `feat/vue-webui-setup-smoke` | `c57be33bf01b3b375a76ec36907ae14e177480e2` | patch-equivalent |
| `feat/vue-webui-setup-welcome-components` | `f7c6ec7aeeb1ab59702bc004fe41a64651f12a78` | patch-equivalent |
| `feat/vue-webui-visual-system` | `e52373406ad087b4482c7c39dcacca980b5d1da9` | ancestor of main |
| `feat/vue-webui-workbench-locale` | `66649238c05a4264513b4435883058037c307bcd` | patch-equivalent |
| `feat/webui-api-endpoint-config` | `e2dd8dc5e38bec8e9658adcffdd65ca1eabd58f8` | ancestor of main |
| `feat/webui-breadcrumbs` | `336dd88eb36a1a64413ef07e9d57c705d6599695` | ancestor of main |
| `feat/webui-editor-minimap` | `855a57c5634b657d295301fb9f9ef9b009c90945` | ancestor of main |
| `feat/webui-file-icons` | `fe727031404144b9b561d5297e14fc840fc5ef1e` | ancestor of main |
| `feat/webui-highlight-coverage` | `f2754a12775f4f53bcdc4deef1827c8090113b57` | ancestor of main |
| `feat/webui-panel-controls` | `5639db2c6401b67acd7aac372c24167c5288221f` | ancestor of main |
| `feat/webui-vscode-highlight` | `aee5039f9d3053e7eeff272fae22d2108f504032` | ancestor of main |
| `feat/webui-vscode-style` | `5c7eb72f610289fb87ae2b1d1daeaf898891f4fa` | ancestor of main |
| `feat/webui-window-title` | `11241e73c3b648960bcda5dcd7e9f353e176748b` | ancestor of main |
| `feat/workspace-search` | `e4631a124afa3ae3fcb7cb910cd14e95433cc5b6` | ancestor of main |
| `fix/apps-layout-preload-entry` | `38ebb7781eb7a1fb6fde4230f775db77c64313dd` | ancestor of main |
| `fix/desktop-e2e-current-ui` | `3fc210cbaa0c181b96e4b7a838acfb12dd72ea8e` | ancestor of main |
| `fix/desktop-e2e-git-fixture` | `89caf57ead6f053c629d4091e0cd1aa7bc3f357d` | ancestor of main |
| `fix/desktop-local-startup` | `ee1ef6d0fdaa84576ee94fa2498f24c744101a30` | ancestor of main |
| `fix/ide-css-nesting` | `d0f9932a560c3b1a27d4249f938bd1fbbbf0de65` | ancestor of main |
| `fix/installer-portable-path-check` | `aa50c32e900f57beedc01190bb8d38e057e45727` | ancestor of main |
| `fix/mobile-refresh-runtime-catalog` | `ae25232c3ce470e835ed14b3b76cf5c2e0ca5d59` | ancestor of main |
| `fix/mobile-saved-device-reconnect` | `7233a9bf3929c23e6cc9d7769925bd9da798c82a` | ancestor of main |
| `fix/pure-black-white-surfaces` | `d1663c0f5ca2bfa5961452d44f1b6f5f53390c9e` | ancestor of main |
| `fix/webui-color-contrast` | `b0401424ac54c3632f7c878d16801286fb3a881e` | patch-equivalent |
| `fix/webui-editor-label` | `b88efe26a278d181962014dcec2ffbacc1466f02` | patch-equivalent |
| `fix/webui-setup-focus` | `f635aa87fd0b397acd4dd3648b911e266f4e873b` | patch-equivalent |
| `integration/ui-fidelity` | `0de91fcf00bb2e138412f9a8ce97cc8828e76611` | ancestor of main |
| `test/desktop-title-row-tray-e2e` | `76a58ef6fc0f6396206566a1bc657133e373e5bc` | ancestor of main |

Restore any of them with `git push origin <commit>:refs/heads/<branch>`.

Two branches were kept because they still carry work that is not in `main`:

- `feat/desktop-tray-update-e2e` — 264 commits from the machine-check line;
  the parts that still apply (a CI gate and a `verify` entry) were re-landed
  in #11 on top of `main`. The branch itself predates the `apps/` move and
  does not merge cleanly; keep it as the record of that line of work.
- `backup/ui-fidelity-steps` — one commit that is not in `main`; kept as a
  backup on purpose.
