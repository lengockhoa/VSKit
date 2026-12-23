// Monaco ships no types for these two internals; editorTheme.ts uses them to
// list every colour id the editor knows.
declare module "monaco-editor/platform/registry/common/platform" {
  export const Registry: { as<T>(id: string): T };
}
declare module "monaco-editor/platform/theme/common/colorUtils" {
  export const Extensions: { ColorContribution: string };
}
