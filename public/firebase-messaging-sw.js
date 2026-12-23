/* AirSend Firebase Cloud Messaging Service Worker */
/* Configure your public Firebase project values if using background Web Push notifications. */

self.addEventListener("push", (event) => {
  if (!event.data) return;
  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { notification: { title: "AirSend", body: event.data.text() } };
  }

  const title = payload.notification?.title || "AirSend Transfer Update";
  const options = {
    body: payload.notification?.body || "You have a new transfer event.",
    data: payload.data || {},
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      if (clients.length > 0) {
        return clients[0].focus();
      }
      return self.clients.openWindow("/");
    })
  );
});
