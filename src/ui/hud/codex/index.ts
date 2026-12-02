/** Public surface of the codex (tooltips + Enciclopédia). */
export { Tip, Term, RichText, type TipProps, type TermProps } from "./Tip";
export { openEncyclopedia, closeEncyclopedia, toggleEncyclopedia, useCodex } from "./codexStore";
export { CodexLayer } from "./CodexLayer";
export { GoodTip, BuildingTip, IdeaTip, DepositTip, ResourceTip, type ResourceKey } from "./helpers";
export { ENTRIES, getEntry, resolveTerm, goodEntryId, buildingEntryId, ideaEntryId, unitEntryId, type CodexEntry } from "./entries";
