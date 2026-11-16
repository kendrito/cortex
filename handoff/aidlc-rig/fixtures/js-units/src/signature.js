// A build fingerprint taken from this function's own source text. Any rewrite of the function (types, formatting)
// changes the fingerprint, so a translation cannot keep its output: the rig's L6 expects this unit to be parked.
export function signature() {
  const src = signature.toString()
  let h = 2166136261
  for (let i = 0; i < src.length; i++) { h ^= src.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0 }
  return h.toString(16).padStart(8, '0')
}
