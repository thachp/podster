// The reader of core's closed sets, checked on sources of its own: it must refuse what it can't read whole, so a
// variant added to the rules without a name, or left out of `ALL`, can't pass as "no drift".
import { columnCheck, constant, coreSets, enumNames, stringArray, subset } from "./core-sets.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };
const throws = (run) => { try { run(); return false; } catch { return true; } };

const source = (variants, arms, all) => `
pub enum Colour {
${variants.map((v) => `    /// A colour.\n    ${v},`).join("\n")}
}
impl Colour {
    pub fn name(self) -> &'static str {
        match self {
${arms.map(([v, text]) => `            Colour::${v} => "${text}",`).join("\n")}
        }
    }
    pub const ALL: [Colour; ${all}] = [];
}
pub enum Other { A, }
impl Other {
    pub fn name(self) -> &'static str {
        match self {
            Other::A => "a",
        }
    }
}
pub const LIMIT: usize = 26;
pub const WORD: &str = "rel_";
`;
const good = source(["Red", "DarkBlue"], [["Red", "red"], ["DarkBlue", "dark_blue"]], 2);
check(enumNames(good, "Colour", "name").join() === "red,dark_blue", "an enum's names come out in declaration order");
check(enumNames(good, "Other", "name").join() === "a", "a second enum in the same file is read by its own arms");
check(throws(() => enumNames(source(["Red", "DarkBlue"], [["Red", "red"]], 2), "Colour", "name")), "a variant with no name is refused");
check(throws(() => enumNames(source(["Red"], [["Red", "red"], ["DarkBlue", "dark_blue"]], 1), "Colour", "name")), "a name for no variant is refused");
check(throws(() => enumNames(source(["Red", "DarkBlue"], [["Red", "red"], ["DarkBlue", "dark_blue"]], 1), "Colour", "name")), "an ALL that leaves a variant out is refused");
check(throws(() => enumNames(source(["Red", "DarkBlue"], [["Red", "red"], ["DarkBlue", "red"]], 2), "Colour", "name")), "two variants sharing a name are refused");
check(throws(() => enumNames(good, "Missing", "name")) && throws(() => enumNames(good, "Colour", "code")), "an unknown enum or method is refused");
check(constant(good, "LIMIT") === "26" && constant(good, "WORD") === "rel_" && throws(() => constant(good, "NOPE")), "constants are read, and a missing one is refused");

const store = "CREATE TABLE paint (id TEXT, colour TEXT NOT NULL CHECK (colour IN ('red', 'dark_blue')), open INTEGER, CHECK ((open IS NOT NULL) = (colour IN ('red'))));\n";
check(columnCheck(store, "paint", "colour").join() === "red,dark_blue", "a column's closed check is read, and a tie that names the column isn't taken for it");
check(throws(() => columnCheck(store, "paint", "id")) && throws(() => columnCheck(store, "canvas", "colour")), "a column with no closed check, and a missing table, are refused");
check(columnCheck("CREATE TABLE IF NOT EXISTS paint (colour TEXT CHECK (colour IN ('red')), PRIMARY KEY (colour)) WITHOUT ROWID;\n", "paint", "colour").join() === "red", "a table made only if it isn't there is read the same");
{
  const made = "CREATE TABLE IF NOT EXISTS paint (colour TEXT CHECK (colour IN ('red')));\n";
  const rebuilt = `${made}CREATE TABLE paint_next (colour TEXT CHECK (colour IN ('red', 'blue')));\nINSERT INTO paint_next SELECT * FROM paint;\nDROP TABLE paint;\nALTER TABLE paint_next RENAME TO paint;\n`;
  check(columnCheck(rebuilt, "paint", "colour").join() === "red,blue", "a table a later step rebuilt is read as rebuilt");
  check(columnCheck(rebuilt.replace("ALTER TABLE paint_next RENAME TO paint;", ""), "paint", "colour").join() === "red", "a `_next` table never renamed into place isn't taken for the table");
}

const asks = (body) => `pub enum Colour {\n    Red,\n    DarkBlue,\n    Green,\n}\nimpl Colour {\n    pub fn warm(self) -> bool {\n        ${body}\n    }\n}\n`;
check(subset(asks("matches!(self, Colour::Red | Colour::Green)"), "Colour", "warm", ["red", "dark_blue", "green"]).join() === "red,green", "a question's variants come out by their names");
check(throws(() => subset(asks("!matches!(self, Colour::Red)"), "Colour", "warm", ["red", "dark_blue", "green"])), "a question that isn't one matches! on self is refused");
check(throws(() => subset(asks("matches!(self, Colour::Red | Colour::Pink)"), "Colour", "warm", ["red", "dark_blue", "green"])), "a question naming something that isn't a variant is refused");
check(throws(() => subset(asks("matches!(self, Colour::Red)"), "Colour", "cold", ["red", "dark_blue", "green"])), "a missing question is refused");

// The real sources read whole.
const real = coreSets(new URL("../../", import.meta.url));
check(real.releaseStatusStates.length === real.releaseStates.length && !real.releaseStatusStates.includes("live") && real.releaseStatusStates.includes("awaiting_confirmation") && real.releaseWaitings.join() === "upload_cap,read_budget,in_flight,settling,idle" && real.releaseStates.length >= 10 && real.unpublishCauses.length >= 11 && real.hostnameRequestStates.length === 6 && real.hostnameSetupStatuses.join() === "proof_pending,provider_pending,active,ended,failed" && real.openHostnameRequestStates.length === 3 && real.servingReleaseStates.join() === "live,served" && real.holdingHostnameClaimStates.join() === "live,ending", "core's own sets are read");

check(real.providerStatuses.includes("active") && real.providerStatuses.includes("moved") && real.providerStatuses.at(-1) === "unknown", "core's fixed provider statuses are read, ending in unknown");
check(JSON.stringify(stringArray('pub const S: [&str; 2] = ["a", "b_c"];', "S")) === '["a","b_c"]', "a string array is read in order");
check(throws(() => stringArray('pub const S: [&str; 3] = ["a", "b"];', "S")), "a string array whose count doesn't match is refused");
check(throws(() => stringArray('pub const S: [&str; 1] = [NAME];', "S")), "a string array of other than plain literals is refused");

if (failed) { console.error(`${failed} core-sets check(s) failed`); process.exit(1); }
console.log("core-sets selftest passed");
