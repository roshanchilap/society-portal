import { apiRequest } from "../api/client";

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export async function getPushStatus(): Promise<{
  supported: boolean;
  configured: boolean;
  subscribed: boolean;
  permission: NotificationPermission | "unsupported";
}> {
  if (!isPushSupported()) {
    return { supported: false, configured: false, subscribed: false, permission: "unsupported" };
  }

  const [vapid, reg] = await Promise.all([
    apiRequest<{ publicKey: string | null; configured: boolean }>("/directory/push/vapid-key").catch(
      () => ({ publicKey: null, configured: false }),
    ),
    navigator.serviceWorker.ready,
  ]);

  const existing = await reg.pushManager.getSubscription();
  return {
    supported: true,
    configured: vapid.configured,
    subscribed: Boolean(existing),
    permission: Notification.permission,
  };
}

export async function subscribeToPush(): Promise<void> {
  if (!isPushSupported()) {
    throw new Error("Push notifications are not supported on this browser.");
  }

  const { publicKey, configured } = await apiRequest<{
    publicKey: string | null;
    configured: boolean;
  }>("/directory/push/vapid-key");

  if (!configured || !publicKey) {
    throw new Error("VAPID push keys are not configured on the server yet.");
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("Notification permission was denied.");
  }

  const reg = await navigator.serviceWorker.ready;
  let subscription = await reg.pushManager.getSubscription();
  if (!subscription) {
    const keyBytes = urlBase64ToUint8Array(publicKey);
    subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes.buffer as ArrayBuffer,
    });
  }

  const json = subscription.toJSON();
  await apiRequest("/directory/push/subscribe", {
    method: "POST",
    body: JSON.stringify({
      endpoint: json.endpoint,
      keys: json.keys,
    }),
  });
}

export async function unsubscribeFromPush(): Promise<void> {
  if (!isPushSupported()) return;
  const reg = await navigator.serviceWorker.ready;
  const subscription = await reg.pushManager.getSubscription();
  if (!subscription) return;

  await apiRequest("/directory/push/unsubscribe", {
    method: "POST",
    body: JSON.stringify({ endpoint: subscription.endpoint }),
  }).catch(() => {});

  await subscription.unsubscribe();
}

export async function sendTestPush(): Promise<{ sent: number }> {
  return apiRequest<{ sent: number }>("/directory/push/test", { method: "POST" });
}
