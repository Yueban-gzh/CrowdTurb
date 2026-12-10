export default function FacilityGlyph({ kind }: { kind: string }) {
  return <svg viewBox="0 0 64 44" aria-hidden="true" className="facility-glyph" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
    {kind === "bench" ? <><path d="M10 25h44v6H10zM14 31v8m36-8v8M13 25V12h38v13M17 17h30M17 21h30" /></> : kind === "kiosk" ? <><path d="M8 13l6-8h36l6 8zM13 13v24h38V13M17 26h30v11H17zM19 13v13m26-13v13" /><path d="M8 13h48v4H8z" /></> : kind === "equipment" ? <><path d="M18 5h28v34H18zM32 5v34m-4-19v8m8-8v8M18 33h28" /></> : kind === "info" ? <><path d="M8 16h48v6H8zM12 22v15h40V22M18 27h28" /><path d="M28 7h8v9h-8z" /></> : kind === "exhibit" ? <><path d="M12 21h40v6H12zM16 27v11h32V27M24 10h16v11H24zM28 6h8v4" /></> : <><path d="M14 13l20-6 17 9v19l-20 6-17-9zM14 13l17 9 20-6M31 22v19" /></>}
  </svg>;
}
