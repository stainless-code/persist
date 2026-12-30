# @stainless-code/persist-devtools

## 0.1.2

### Patch Changes

- [#161](https://github.com/stainless-code/persist/pull/161) [`4a45a12`](https://github.com/stainless-code/persist/commit/4a45a125fbeecb5a782e6b4f012978009efc8d5d) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - `require()` and Jest find the packages. They get the same file as `import`. Jest has to compile ES modules in `node_modules`; the README shows the setting, and what helps with Valtio, Preact, Solid and Seroval in CommonJS code.
- Updated dependencies [[`bd1aa86`](https://github.com/stainless-code/persist/commit/bd1aa86123e98da7c01be3828a36d6faaa282919), [`c6a16b5`](https://github.com/stainless-code/persist/commit/c6a16b5f206d4a30b7e0add4d96de76edff19bc0), [`4a45a12`](https://github.com/stainless-code/persist/commit/4a45a125fbeecb5a782e6b4f012978009efc8d5d), [`caf3519`](https://github.com/stainless-code/persist/commit/caf3519aabe012ae199a0bd51e943bb82c2ab1d6)]:
  - @stainless-code/persist@0.9.0

## 0.1.1

### Patch Changes

- [#105](https://github.com/stainless-code/persist/pull/105) [`13b81b2`](https://github.com/stainless-code/persist/commit/13b81b2bf7d04e57c1824d800416ed330c496c2e) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - Attaching Persist inside an effect no longer hangs the app during development. In a Vue `watchEffect` or a MobX `autorun`, the effect ran again with each change of the store, and with Pinia it never ended.

  If a store changes in the same moment as it is attached, nobody knows what it starts with. The panel says "Can’t say yet" then, when that counts.

- Updated dependencies [[`13b81b2`](https://github.com/stainless-code/persist/commit/13b81b2bf7d04e57c1824d800416ed330c496c2e), [`dab0034`](https://github.com/stainless-code/persist/commit/dab0034a8a684e44041b23de27f9c4579f17ccbd), [`a28a652`](https://github.com/stainless-code/persist/commit/a28a6522f9287f4fff3e15729047a2177e8061fe)]:
  - @stainless-code/persist@0.7.3

## 0.1.0

### Minor Changes

- [#86](https://github.com/stainless-code/persist/pull/86) [`d45aa33`](https://github.com/stainless-code/persist/commit/d45aa33980faa8ef94be96a3b8daa89ca3e1ce32) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - A panel for TanStack Devtools that shows what is saved right now, and what a reload would bring back. It works with React, Preact, Solid, Vue, Svelte, Angular, and without a framework. [How to add it](https://stainless-code.com/persist/guides/inspect).

### Patch Changes

- [#89](https://github.com/stainless-code/persist/pull/89) [`08ff5c4`](https://github.com/stainless-code/persist/commit/08ff5c4c958cbee9d54472c420a49e1139ab34fe) Thanks [@SutuSebastian](https://github.com/SutuSebastian)! - A tab that is still open after a release doesn't overwrite what the newer version of your app has saved. It stops saving, and the new option `onOutdated` lets you [ask for a reload](https://stainless-code.com/persist/guides/change-the-shape#a-tab-that-is-still-open).
- Updated dependencies [[`d45aa33`](https://github.com/stainless-code/persist/commit/d45aa33980faa8ef94be96a3b8daa89ca3e1ce32), [`08ff5c4`](https://github.com/stainless-code/persist/commit/08ff5c4c958cbee9d54472c420a49e1139ab34fe), [`87fa26e`](https://github.com/stainless-code/persist/commit/87fa26ea4baaef3ad0c91352e6580381081def31)]:
  - @stainless-code/persist@0.7.0
