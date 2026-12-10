import { addDaysKey, dateKeyInZone, formatDayKey } from "@serviceprolink/shared";
import { useEffect, useState } from "react";
import { Pressable, RefreshControl, ScrollView, View } from "react-native";
import { Text, TextInput } from "../i18n";
import { api, ApiError, companyTimeZone } from "../api";
import { confirmAction, ui } from "../office/ui";
import { KeyboardScrollView } from "../office/KeyboardScroll";
import { colors } from "../theme";

/**
 * HCP-style Tasks (Dec 9 2026): to-dos with an assignee and a due date. The office sees everyone's; field techs see
 * their own and make tasks for themselves. Assignees get a push when given a task and on the morning it's due.
 */
type Task = { id: string; title: string; description: string | null; assigneeUserId: string | null; assigneeName: string | null; dueDate: string | null; customerName: string | null; jobId: string | null; jobNumber: string | null; source: string; completed: boolean; completedByName: string | null; createdByName: string | null };
type Person = { id: string; name: string; active: boolean };

export function TasksScreen({ onBack, backLabel, office, meId, onOpenJob }: { onBack: () => void; backLabel: string; office: boolean; meId: string | null; onOpenJob: (jobId: string) => void }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [status, setStatus] = useState<"open" | "done">("open");
  const [scope, setScope] = useState<"all" | "mine">(office ? "all" : "mine");
  const [people, setPeople] = useState<Person[]>([]);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [due, setDue] = useState<string | null>(null);
  const [assignee, setAssignee] = useState<string | null>(meId);
  const [zone, setZone] = useState("America/Chicago");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  async function load() {
    try {
      const data = await api<{ tasks: Task[] }>(`/tasks?status=${status}&scope=${scope}`);
      setTasks(data.tasks);
      setError("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? "Offline. Tasks need a connection." : err instanceof Error ? err.message : "Tasks didn't load.");
    }
  }
  useEffect(() => {
    void load();
  }, [status, scope]);
  useEffect(() => {
    void companyTimeZone().then(setZone);
    if (office) api<{ users: Person[] }>("/users").then((d) => setPeople(d.users.filter((u) => u.active))).catch(() => undefined);
  }, [office]);

  const today = dateKeyInZone(new Date(), zone);

  async function add() {
    if (!title.trim()) return setError("What needs to be done?");
    setBusy(true);
    try {
      await api("/tasks", { method: "POST", body: JSON.stringify({ title: title.trim(), dueDate: due, assigneeUserId: office ? assignee : undefined }) });
      setTitle("");
      setDue(null);
      setAdding(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The task didn't save.");
    } finally {
      setBusy(false);
    }
  }

  async function toggle(task: Task) {
    try {
      await api(`/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ completed: !task.completed }) });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save.");
    }
  }

  async function remove(task: Task) {
    if (!(await confirmAction("Delete task?", task.title, "Delete"))) return;
    try {
      await api(`/tasks/${task.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't delete.");
    }
  }

  const dueChoices: [string, string | null][] = [["No date", null], ["Today", today], ["Tomorrow", addDaysKey(today, 1)], ["Next week", addDaysKey(today, 7)]];

  return (
    <KeyboardScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load().finally(() => setRefreshing(false)); }} />}>
      <Pressable onPress={onBack}><Text style={ui.back}>‹ {backLabel}</Text></Pressable>
      <View style={ui.between}>
        <Text style={ui.title}>Tasks</Text>
        <Pressable onPress={() => setAdding(!adding)} testID="task-add-open"><Text style={ui.link}>{adding ? "Cancel" : "+ New task"}</Text></Pressable>
      </View>
      <View style={[ui.row, { marginTop: 8, flexWrap: "wrap" }]}>
        {(["open", "done"] as const).map((key) => (
          <Pressable key={key} style={[ui.chip, status === key && ui.chipOn]} onPress={() => setStatus(key)}><Text style={status === key ? ui.chipOnText : ui.chipText}>{key === "open" ? "To do" : "Done"}</Text></Pressable>
        ))}
        {office ? (["all", "mine"] as const).map((key) => (
          <Pressable key={key} style={[ui.chip, scope === key && ui.chipOn]} onPress={() => setScope(key)}><Text style={scope === key ? ui.chipOnText : ui.chipText}>{key === "all" ? "Everyone" : "Mine"}</Text></Pressable>
        )) : null}
      </View>
      {adding ? (
        <View style={ui.card}>
          <TextInput testID="task-title" style={ui.input} placeholder="What needs to be done?" value={title} onChangeText={setTitle} autoFocus />
          <Text style={ui.label}>Due</Text>
          <View style={[ui.row, { flexWrap: "wrap", marginTop: 6 }]}>
            {dueChoices.map(([label, value]) => (
              <Pressable key={label} style={[ui.chip, due === value && ui.chipOn]} onPress={() => setDue(value)}><Text style={due === value ? ui.chipOnText : ui.chipText}>{label}</Text></Pressable>
            ))}
          </View>
          {office && people.length ? (
            <>
              <Text style={ui.label}>Assign to</Text>
              <View style={[ui.row, { flexWrap: "wrap", marginTop: 6 }]}>
                {people.map((p) => (
                  <Pressable key={p.id} style={[ui.chip, assignee === p.id && ui.chipOn]} onPress={() => setAssignee(p.id)}><Text style={assignee === p.id ? ui.chipOnText : ui.chipText}>{p.id === meId ? "Me" : p.name.split(" ")[0]}</Text></Pressable>
                ))}
              </View>
            </>
          ) : null}
          <Pressable style={[ui.primary, busy && ui.disabled]} disabled={busy} onPress={() => void add()} testID="task-save"><Text style={ui.primaryText}>{busy ? "Saving…" : "Add task"}</Text></Pressable>
        </View>
      ) : null}
      {error ? <Text style={ui.error}>{error}</Text> : null}
      {tasks.length === 0 && !error ? <Text style={ui.empty}>{status === "open" ? "Nothing to do. Nice." : "No finished tasks yet."}</Text> : null}
      {tasks.map((task) => {
        const late = !task.completed && task.dueDate && task.dueDate < today;
        return (
          <View key={task.id} style={ui.card}>
            <View style={ui.between}>
              <Pressable onPress={() => void toggle(task)} style={{ flex: 1, flexDirection: "row", gap: 10 }} testID={`task-toggle-${task.id}`}>
                <Text style={{ fontSize: 20, color: task.completed ? colors.complete : colors.muted }}>{task.completed ? "☑" : "☐"}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={[ui.cardTitle, task.completed && { textDecorationLine: "line-through", color: colors.muted }]}>{task.title}</Text>
                  <Text style={[ui.hint, late ? { color: colors.attention } : null]}>
                    {[task.dueDate ? `${late ? "Overdue · " : ""}Due ${task.dueDate === today ? "today" : formatDayKey(task.dueDate)}` : null, office && task.assigneeName ? task.assigneeName : null, task.customerName, task.source === "plan" ? "Service plan" : null].filter(Boolean).join(" · ")}
                  </Text>
                </View>
              </Pressable>
              <Pressable onPress={() => void remove(task)}><Text style={[ui.hint, { color: colors.attention }]}>Delete</Text></Pressable>
            </View>
            {task.jobId ? <Pressable onPress={() => onOpenJob(task.jobId!)}><Text style={[ui.link, { marginTop: 6 }]}>Open job {task.jobNumber}</Text></Pressable> : null}
          </View>
        );
      })}
    </KeyboardScrollView>
  );
}
