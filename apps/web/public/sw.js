// A notice brings no content, so this is all that it can say.
self.addEventListener("push", (event) => {
  event.waitUntil(self.registration.showNotification("There is something new for you in Nenos", { tag: "nenos", renotify: true }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(clients.matchAll({ type: "window" }).then((open) => (open[0] ? open[0].focus() : clients.openWindow("/"))));
});
