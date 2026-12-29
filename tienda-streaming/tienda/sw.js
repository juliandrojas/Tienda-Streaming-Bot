/* ===== EL AYUDANTE DE LA TIENDA =====
   Dos trabajos:
   1. Que Android ofrezca instalar la tienda como app.
   2. Guardar la última copia buena de la tienda, para que abra
      aunque el internet falle.

   SIEMPRE intenta primero la copia de internet. Así, cuando subes una
   versión nueva, el cliente la recibe. La copia guardada solo se usa
   si no hay señal. */

const CAJON = "tienda-v1";

self.addEventListener("install", e => {
  self.skipWaiting();
  e.waitUntil(
    caches.open(CAJON).then(c =>
      c.addAll(["./", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png"])
       .catch(() => {}))
  );
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(ns => Promise.all(ns.filter(n => n !== CAJON).map(n => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", e => {
  const pet = e.request;
  if(pet.method !== "GET") return;

  const url = new URL(pet.url);
  if(url.origin !== self.location.origin) return;   /* la base de datos nunca se guarda */

  e.respondWith(
    fetch(pet)
      .then(r => {
        if(r && r.ok){
          const copia = r.clone();
          caches.open(CAJON).then(c => c.put(pet, copia)).catch(() => {});
        }
        return r;
      })
      .catch(() => caches.match(pet).then(g => g || caches.match("./")))
  );
});
