"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { ApiError, api } from "@/lib/api";
import { AreaTypeSelect } from "@/components/trade-settings";

type ChannelResponse = {
  channel: {
    name: string;
    preferenceEnabled: boolean;
    providerStatus: "unavailable";
    connected: false;
    canActivate: false;
    activationBlockedReason: string;
  };
  canEdit: boolean;
  effect: "off" | "preference_only";
  notice?: string;
};

type Estimate = {
  id: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  areaType: string | null;
  notes: string | null;
  requestedWindow: string | null;
  source: string;
  status: string;
};

export default function BookingPage() {
  const [channel, setChannel] = useState<ChannelResponse | null>(null);
  const [estimates, setEstimates] = useState<Estimate[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);

  async function load() {
    try {
      const channelRes = await api<ChannelResponse>("/settings/booking-channels");
      setChannel(channelRes);
      if (channelRes.canEdit) {
        const estimateRes = await api<{ estimates: Estimate[] }>("/estimate-requests");
        setEstimates(estimateRes.estimates);
      } else {
        setEstimates([]);
      }
      setError("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Booking settings didn't load.");
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function savePreference(preferenceEnabled: boolean) {
    setPending(true);
    setNotice("");
    try {
      const saved = await api<ChannelResponse>("/settings/booking-channels", {
        method: "PATCH",
        body: JSON.stringify({ preferenceEnabled }),
      });
      setChannel(saved);
      setNotice(saved.notice || "Preference saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That preference didn't save.");
    } finally {
      setPending(false);
    }
  }

  async function addEstimate(form: FormData) {
    setError("");
    setNotice("");
    try {
      await api("/estimate-requests", {
        method: "POST",
        body: JSON.stringify({
          firstName: form.get("firstName"),
          lastName: form.get("lastName"),
          phone: form.get("phone"),
          areaType: form.get("areaType"),
          notes: form.get("notes"),
          requestedWindow: form.get("requestedWindow"),
          source: "office",
        }),
      });
      setNotice("Estimate request saved for office review. It is not from Google and it is not on the calendar.");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The estimate request didn't save.");
    }
  }

  async function decide(id: string, decision: "approve" | "decline") {
    setError("");
    try {
      const result = await api<{ notice: string }>(`/estimate-requests/${id}/${decision}`, { method: "POST" });
      setNotice(result.notice);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That decision didn't save.");
    }
  }

  if (!channel && error) return <p className="text-sm text-attention">{error}</p>;
  if (!channel) return <p className="text-sm text-muted">Loading booking settings…</p>;
  const enabled = channel.channel.preferenceEnabled;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="display text-4xl">Booking channel</h1>
        <p className="mt-2 text-sm text-muted">
          Google Search AI Mode can recommend a home-service business and hand the person a request form. That path belongs to products that connect a Google Business Profile to their own booking system. ServiceProLink does not.
        </p>
      </div>

      <section className="rounded-xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="display text-2xl">Connection</h2>
          <span className="rounded-full bg-attention/10 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-attention">Not connected</span>
        </div>
        <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs font-semibold uppercase text-muted">Provider</dt>
            <dd>Unavailable</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase text-muted">Google</dt>
            <dd>Not connected</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase text-muted">Activation</dt>
            <dd>Cannot occur</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase text-muted">Discovery</dt>
            <dd>Not available from this app</dd>
          </div>
        </dl>
        <p className="mt-4 text-sm">{channel.channel.activationBlockedReason}</p>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-muted">
          <li>A supported booking provider would have to be connected to a Google Business Profile.</li>
          <li>The business address would have to match that profile.</li>
          <li>Coating work would come in as an estimate request. An installation would not be booked automatically.</li>
        </ul>
      </section>

      <section className="rounded-xl border border-line bg-panel p-4">
        <h2 className="display text-2xl">Preference</h2>
        <p className="mt-1 text-sm text-muted">
          This switch records whether this business wants Google AI Mode requests considered later. It does not connect Google, publish the business, or accept outside requests.
        </p>
        <label className="mt-4 flex items-start gap-3 text-sm">
          <input
            className="mt-1 h-4 w-4"
            type="checkbox"
            checked={enabled}
            disabled={!channel.canEdit || pending}
            onChange={(event) => void savePreference(event.target.checked)}
          />
          <span>
            <span className="font-semibold">{enabled ? "On" : "Off"}</span>
            <span className="mt-1 block text-muted">
              {enabled
                ? "Saved as a preference only. The connection above is still unavailable, so nothing is activated."
                : "Off. ServiceProLink will not treat Google AI Mode as a request source for this business."}
            </span>
          </span>
        </label>
        {!channel.canEdit ? <p className="mt-3 text-sm text-muted">Only the office can change this preference.</p> : null}
      </section>

      {notice ? <p className="rounded-md bg-complete/10 px-3 py-2 text-sm text-complete">{notice}</p> : null}
      {error ? <p className="text-sm text-attention">{error}</p> : null}

      <section className="rounded-xl border border-line bg-panel p-4">
        <h2 className="display text-2xl">Office estimate requests</h2>
        <p className="mt-1 text-sm text-muted">
          These are written by the office. They are not from Google. Approving one keeps it off the calendar until someone schedules it on the board.
        </p>
        {channel.canEdit ? (
          <form
            className="mt-4 grid gap-3 sm:grid-cols-2"
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              void addEstimate(new FormData(form)).then(() => form.reset());
            }}
          >
            <div>
              <Label htmlFor="firstName">First name</Label>
              <Input id="firstName" name="firstName" required />
            </div>
            <div>
              <Label htmlFor="lastName">Last name</Label>
              <Input id="lastName" name="lastName" />
            </div>
            <div>
              <Label htmlFor="phone">Phone</Label>
              <Input id="phone" name="phone" />
            </div>
            <div className="sm:col-span-2 text-[12px] text-muted">If you collect a phone number, record call consent on the customer record. Florida sales calls need the caller name, calling technology, authorized number, and a statement that consent is not required to purchase.</div>
            <div>
              <Label htmlFor="areaType">Area</Label>
              <AreaTypeSelect className="h-10 w-full rounded-md border border-line bg-panel px-3 text-sm" />
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="requestedWindow">Time they mentioned</Label>
              <Input id="requestedWindow" name="requestedWindow" placeholder="Kept as a note. Not booked." />
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="notes">What they want quoted</Label>
              <Input id="notes" name="notes" />
            </div>
            <div className="sm:col-span-2">
              <Button type="submit">Save estimate request</Button>
            </div>
          </form>
        ) : null}
        <ul className="mt-4 space-y-3">
          {estimates.length === 0 ? <li className="text-sm text-muted">No office estimate requests yet.</li> : null}
          {estimates.map((estimate) => (
            <li key={estimate.id} className="rounded-lg border border-line px-3 py-3 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-semibold">
                    {estimate.firstName} {estimate.lastName}
                  </p>
                  <p className="text-muted">
                    {estimate.status} · office · {estimate.areaType?.replaceAll("_", " ") || "area not set"}
                    {estimate.phone ? ` · ${estimate.phone}` : ""}
                  </p>
                  {estimate.requestedWindow ? <p className="mt-1">Mentioned time, not booked: {estimate.requestedWindow}</p> : null}
                  {estimate.notes ? <p className="mt-1">{estimate.notes}</p> : null}
                </div>
                {estimate.status === "pending" && channel.canEdit ? (
                  <div className="flex gap-2">
                    <Button type="button" size="sm" onClick={() => void decide(estimate.id, "approve")}>
                      Approve estimate
                    </Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => void decide(estimate.id, "decline")}>
                      Decline
                    </Button>
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
