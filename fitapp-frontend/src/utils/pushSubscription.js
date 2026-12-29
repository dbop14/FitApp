const sameBytes = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i])

// This browser's push subscription for the server's public key. A subscription only works with
// the key it was made for, so after the key was replaced this makes a new one. `replaced` is
// then the old one's address, which the server should forget.
export async function subscriptionForKey(pushManager, applicationServerKey) {
  let subscription = await pushManager.getSubscription()
  let replaced = null
  // Older browsers don't say which key it is for: keep it then.
  const madeFor = subscription?.options?.applicationServerKey
  if (madeFor && !sameBytes(new Uint8Array(madeFor), applicationServerKey)) {
    replaced = subscription.endpoint
    await subscription.unsubscribe()
    subscription = null
  }
  subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
  return { subscription, replaced }
}
