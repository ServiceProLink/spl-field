"use client";

import { useParams } from "next/navigation";
import { PersonView } from "@/components/PersonView";

export default function PersonPage() {
  const params = useParams<{ id: string }>();
  return <PersonView personId={params.id} />;
}
