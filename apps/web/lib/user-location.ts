export type UserCoords = {
  lat: number
  lon: number
}

const LOCATION_EVENT = "lesslonely:user-location"

let cachedCoords: UserCoords | null = null

export function getCachedUserCoords(): UserCoords | null {
  return cachedCoords
}

export function setCachedUserCoords(coords: UserCoords | null): void {
  cachedCoords = coords
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(LOCATION_EVENT, { detail: coords }))
  }
}

export function subscribeUserCoords(
  listener: (coords: UserCoords | null) => void
): () => void {
  if (typeof window === "undefined") return () => {}
  const handler = (event: Event) => {
    const custom = event as CustomEvent<UserCoords | null>
    listener(custom.detail ?? null)
  }
  window.addEventListener(LOCATION_EVENT, handler)
  return () => window.removeEventListener(LOCATION_EVENT, handler)
}

/**
 * Resolves the user's coordinates ONLY if location permission is already granted
 * (never triggers a browser permission prompt on its own).
 */
export async function getGrantedUserCoords(): Promise<UserCoords | null> {
  if (cachedCoords) return cachedCoords
  if (
    typeof navigator === "undefined" ||
    !navigator.geolocation ||
    !navigator.permissions?.query
  ) {
    return null
  }

  try {
    const status = await navigator.permissions.query({
      name: "geolocation",
    })
    if (status.state !== "granted") return null
  } catch {
    return null
  }

  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const coords = {
          lat: position.coords.latitude,
          lon: position.coords.longitude,
        }
        setCachedUserCoords(coords)
        resolve(coords)
      },
      () => resolve(null),
      { enableHighAccuracy: false, timeout: 4000, maximumAge: 300_000 }
    )
  })
}
