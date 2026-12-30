// Läuft vor dem ersten Zeichnen, damit das Farbschema nicht flackert.
try {
  const t = localStorage.getItem('theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch { /* ohne Speicher gilt die Systemeinstellung */ }
