"use client";

import { useParams } from "next/navigation";
import { PersonView } from "@/components/PersonView";

export default function MessageThreadPage() {
  const params = useParams<{ partyId: string }>();
  return <PersonView personId={params.partyId} />;
}
