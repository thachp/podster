/**
 * DOMPurify's stand-in in the parse worker only (S0): Mermaid's class and state parsers call `addHook`, and a worker has no
 * window for the real one. Nothing the parse worker makes is ever shown, so passing text through here exposes nothing.
 * The renderer frame and the page use the real DOMPurify.
 */
const shim = {
  sanitize: (value: unknown) => String(value),
  addHook() {},
  removeHook() {},
  removeHooks() {},
  removeAllHooks() {},
  setConfig() {},
  clearConfig() {},
  isValidAttribute: () => false,
  isSupported: false,
};

export default shim;
