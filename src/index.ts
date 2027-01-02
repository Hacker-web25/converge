// converge: an offline-first shared checklist built on CRDTs.
export {
  addItem,
  compareItemIds,
  emptyChecklist,
  latestStamp,
  listItems,
  mergeChecklists,
  removeItem,
  restoreItem,
  setDone,
  setText,
  syncChecklist,
  type ChecklistItem,
  type ChecklistState,
  type ItemFields,
} from "./checklist";
export { Cluster, type ClusterOptions, type ClusterRefusal, type ClusterRefusedBy } from "./cluster";
export { ClockDriftError, HybridClock, type ClockOptions, type WallClock } from "./clock";
export { describeDuration } from "./duration";
export {
  decodeChecklist,
  encodeChecklist,
  encodeSaved,
  FORGOTTEN_VERSION,
  RETIRED_VERSION,
  ROSTER_VERSION,
  SAVED_VERSION,
  VERSION,
  type DecodeResult,
} from "./codec";
export { canonicalForm, digestOf } from "./digest";
export {
  covers,
  dominates,
  emptyFrontier,
  frontierOf,
  mergeFrontiers,
  newestStamp,
  observe,
  sameFrontier,
  type Frontier,
} from "./frontier";
export {
  canonicalForgotten,
  compareTags,
  emptyForgotten,
  forgottenList,
  mergeForgotten,
  newestForgotten,
  readForgotten,
  sameForgotten,
  type Forgotten,
  type ReadForgotten,
} from "./forgotten";
export { compareHlc, type Hlc } from "./hlc";
export { mergeRegister, writeRegister, type LwwRegister } from "./lww";
export {
  SimNetwork,
  type Handler,
  type NetworkOptions,
  type NetworkStats,
  type NodeId,
} from "./network";
export {
  MAX_CLEARED,
  MAX_NOTICE_TAGS,
  MAX_VIEWS,
  Peer,
  type PeerOptions,
  type PeerSettings,
  type Refusal,
  type RefusedBy,
  type SendFn,
  type SyncMessage,
} from "./peer";
export {
  admitDevice,
  canonicalMembership,
  canonicalRoster,
  countingRoster,
  emptyRoster,
  isUnmanaged,
  MAX_MEMBER_NAME_LENGTH,
  MAX_MEMBERS,
  memberNameProblem,
  membershipProblem,
  membersOf,
  mergeMemberships,
  mergeRosters,
  readMembers,
  retireDevice,
  retiredOf,
  rosterDigest,
  sameMembership,
  sameRoster,
  unmanaged,
  type Membership,
  type ReadMembers,
  type Roster,
} from "./roster";
export { clearTombstones } from "./tombstones";
export {
  loadChecklist,
  saveChecklist,
  type CopyReport,
  type LoadOutcome,
  type LoadResult,
} from "./persist";
export { MemoryStore, type Store } from "./store";
export {
  addToSet,
  elements,
  emptyOrSet,
  hasElement,
  isTag,
  mergeOrSets,
  parseTag,
  removeFromSet,
  tagOf,
  type OrSetState,
  type Tag,
} from "./orset";
