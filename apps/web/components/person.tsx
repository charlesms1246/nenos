export function Person({ name, seat }: { name: string | null; seat: number }) {
  if (!name) return <span className="person empty"><i />Empty seat</span>;
  return <span className="person"><i style={{ "--hue": (seat * 137) % 360 } as React.CSSProperties}>{name[0]}</i>{name}</span>;
}
