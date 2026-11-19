const SERVICES = [
  { name: "Garage floor coating", unit: "sq ft", price: 6.5 },
  { name: "Patio coating", unit: "sq ft", price: 7 },
  { name: "Pool deck coating", unit: "sq ft", price: 8 },
  { name: "Crack and spall repair", unit: "each", price: 150 },
  { name: "Moisture test", unit: "each", price: 0 },
];

export default function PriceBookPage() {
  return (
    <div>
      <h1 className="text-2xl font-medium">Price book</h1>
      <div className="mt-3 flex gap-2 text-[11px]">
        {["Services", "Materials"].map((tab) => <span key={tab} className="rounded-full bg-tint px-3 py-1 font-semibold">{tab}</span>)}
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <section className="rounded-lg border border-line bg-white p-4">
          <p className="text-sm font-medium">Concrete coatings</p>
          <p className="text-xs text-muted">Fortress floor work. Not a customer price.</p>
        </section>
      </div>
      <div className="mt-4 overflow-x-auto rounded-lg border border-line bg-white">
        <table className="min-w-full text-left text-[12px]">
          <thead className="text-[10px] uppercase text-muted"><tr><th className="px-3 py-2">Service</th><th className="px-3 py-2">Unit</th><th className="px-3 py-2">Price</th></tr></thead>
          <tbody>
            {SERVICES.map((service) => (
              <tr key={service.name} className="border-t border-line">
                <td className="px-3 py-2">{service.name}</td>
                <td className="px-3 py-2">{service.unit}</td>
                <td className="px-3 py-2">${service.price.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
