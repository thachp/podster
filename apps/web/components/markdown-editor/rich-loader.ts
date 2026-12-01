/** Loads the formatting editor's chunk. Its own module so component tests can keep the plain box (test/setup.ts). */
export const loadRich = () => Promise.all([import("./rich-editor"), import("./markdown")]).then(([editor, markdown]) => ({ RichEditor: editor.RichEditor, roundTrips: markdown.roundTrips }));
export type Rich = Awaited<ReturnType<typeof loadRich>>;
