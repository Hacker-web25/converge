/**
 * Documents as version 1 of the saved format wrote them, kept as literal text. A device that was
 * saving under version 1 before the frontier existed left copies like these in storage, and what
 * reads a saved document has to go on reading them. They are text on purpose: building them with
 * the writer would let a change to the writer change the documents the reader is tested against.
 */
export const V1_EMPTY =
  '{"format":"converge-checklist","version":1,"adds":[],"removed":[],"fields":[],"digest":"11e3264a4cb97d"}';

/** One item, "milk", added on a phone whose clock stood still at 1000. */
export const V1_MILK =
  '{"format":"converge-checklist","version":1,' +
  '"adds":[["1000:3:phone","1000:0:phone"]],"removed":[],' +
  '"fields":[["1000:0:phone",{' +
  '"text":{"value":"milk","stamp":{"wall":1000,"counter":1,"node":"phone"}},' +
  '"done":{"value":false,"stamp":{"wall":1000,"counter":2,"node":"phone"}}}]],' +
  '"digest":"16f4080e67d2a0"}';

/**
 * Two devices: the phone added milk, edited it and removed it; the laptop added eggs, and the
 * phone ticked them after hearing of them. The newest stamp from the phone is the tick, and the
 * laptop's is the tag of its add.
 */
export const V1_TWO_DEVICES =
  '{"format":"converge-checklist","version":1,' +
  '"adds":[["1000:3:phone","1000:0:phone"],["2000:3:laptop","2000:0:laptop"]],' +
  '"removed":["1000:3:phone"],' +
  '"fields":[["1000:0:phone",{' +
  '"text":{"value":"oat milk","stamp":{"wall":1000,"counter":4,"node":"phone"}},' +
  '"done":{"value":false,"stamp":{"wall":1000,"counter":2,"node":"phone"}}}],' +
  '["2000:0:laptop",{' +
  '"text":{"value":"eggs 🥚","stamp":{"wall":2000,"counter":1,"node":"laptop"}},' +
  '"done":{"value":true,"stamp":{"wall":2000,"counter":5,"node":"phone"}}}]],' +
  '"digest":"0d98c6095ad8cf"}';
