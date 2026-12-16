const components = ["walls", "obstacles", "facilities", "passages", "openings"];

export function componentCount(geometry) {
  return components.reduce((n, key) => n + (geometry[key]?.length ?? 0), 0);
}

export function clearComponents(geometry) {
  for (const key of components) {
    // Preserve the shape of older scenes without the optional openings field.
    if (key !== "openings" || key in geometry) geometry[key] = [];
  }
}
