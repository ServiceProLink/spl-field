import { ES_MORE } from "./es2";

/**
 * Spanish (Dec 9 2026). Exact English text on screen -> Spanish. Anything missing stays in English,
 * so a new screen never breaks; it just isn't translated yet. Customer-facing text (estimates, invoices, texts) is not translated here.
 */
export const ES: Record<string, string> = {
  // Tabs and menus
  Home: "Inicio", Jobs: "Trabajos", Schedule: "Horario", Inbox: "Mensajes", Pipeline: "Embudo", Estimates: "Presupuestos", Customers: "Clientes", More: "Más", Account: "Cuenta",
  "My estimates": "Mis presupuestos", "Time clock": "Reloj de horas", Alerts: "Alertas", Tasks: "Tareas", "Team chat": "Chat del equipo", "Photo issues": "Problemas con fotos", "Send feedback": "Enviar comentarios",
  "Team schedule": "Horario del equipo", Leaderboard: "Clasificación", Reports: "Informes", Language: "Idioma", "Unlock with fingerprint or face": "Desbloquear con huella o cara",
  // Common buttons
  Cancel: "Cancelar", Save: "Guardar", Delete: "Borrar", Close: "Cerrar", Remove: "Quitar", Send: "Enviar", Open: "Abrir", Add: "Agregar", Done: "Listo", Edit: "Editar", Back: "Atrás",
  Approve: "Aprobar", Reject: "Rechazar", Record: "Registrar", Call: "Llamar", Text: "Mensaje", Email: "Correo", Navigate: "Navegar", Start: "Empezar", Complete: "Completar", Answer: "Responder",
  "Sign in": "Iniciar sesión", "Sign out": "Cerrar sesión", "Signing in…": "Iniciando sesión…", "Sign-in failed.": "No se pudo iniciar sesión.", Password: "Contraseña",
  "Show password": "Mostrar contraseña", "Hide password": "Ocultar contraseña",
  "Homeowner self-measure link": "Enlace para que el cliente mida", "Creating link…": "Creando enlace…", "Copy link": "Copiar enlace", Share: "Compartir",
  "Saving…": "Guardando…", "Loading…": "Cargando…", "Deleting…": "Borrando…", "Saving changes…": "Guardando cambios…", "All changes saved.": "Todos los cambios guardados.", "Changes save automatically.": "Los cambios se guardan solos.", "Changes aren't saved yet.": "Los cambios aún no se guardan.",
  Today: "Hoy", Tomorrow: "Mañana", "This week": "Esta semana", "Next week": "Próxima semana", "Earlier week": "Semana anterior", TODAY: "HOY", "THIS WEEK": "ESTA SEMANA", All: "Todos", Mine: "Míos", Everyone: "Todos",
  "Show details": "Ver detalles", "Hide details": "Ocultar detalles", "Show the whole week": "Ver toda la semana", Note: "Nota", "Save note": "Guardar nota", From: "De", Until: "Hasta", Due: "Vence",
  // Jobs
  "Today's jobs": "Trabajos de hoy", "Open jobs": "Trabajos abiertos", "Search jobs": "Buscar trabajos", "No jobs match that search.": "Ningún trabajo coincide.", "Jobs didn't load.": "Los trabajos no cargaron.",
  "Job didn't load.": "El trabajo no cargó.", "Loading job…": "Cargando trabajo…", Job: "Trabajo", "This job": "Este trabajo", "Job started": "Trabajo empezado", "Job finished": "Trabajo terminado", "Job created": "Trabajo creado",
  "On my way": "En camino", "On my way sent.": "Aviso de en camino enviado.", "On my way text": "Mensaje de en camino", "Mark on my way, no text": "Marcar en camino, sin mensaje", "Marked on my way. No text sent.": "Marcado en camino. No se envió mensaje.",
  "Send text": "Enviar mensaje", "Send text and mark on my way": "Enviar mensaje y marcar en camino", "Start job": "Empezar trabajo", "Complete job": "Completar trabajo", "Mark complete": "Marcar completado", "This job is already complete.": "Este trabajo ya está completo.",
  "Text the customer that the job is done": "Avisar al cliente que el trabajo está listo", "Text the customer?": "¿Enviar mensaje al cliente?", "Notify customer": "Avisar al cliente", "Gate code": "Código del portón", "No gate code on file": "No hay código del portón",
  "No address yet": "Aún sin dirección", "No city": "Sin ciudad", "No date": "Sin fecha", "Scheduled": "Programado", Unscheduled: "Sin programar", Completed: "Completado", Reschedule: "Reprogramar", "Nothing scheduled": "Nada programado",
  "Line items": "Partidas", Qty: "Cant.", "Price each": "Precio c/u", Subtotal: "Subtotal", Total: "Total", Material: "Material", Service: "Servicio", "Invoice & payment": "Factura y pago", "No invoice yet.": "Aún no hay factura.", "Payment history": "Historial de pagos", "No payments yet.": "Aún no hay pagos.",
  "Other open jobs": "Otros trabajos abiertos", "Open the day's route in Maps": "Abrir la ruta del día en Mapas", "Customer signed": "El cliente firmó", "Job fields": "Campos del trabajo", "Checklist PDF": "PDF de la lista",
  "Offline. Showing the last copy of this job.": "Sin conexión. Mostrando la última copia de este trabajo.", "Offline. Showing the last jobs saved on this phone.": "Sin conexión. Mostrando los últimos trabajos guardados.", "Offline. On my way needs a connection.": "Sin conexión. En camino necesita conexión.",
  "The text didn't go out.": "El mensaje no salió.", "That didn't save.": "No se guardó.", "That didn't go through.": "No se completó.", "That didn't delete.": "No se borró.",
  // Checklist
  Checklist: "Lista de control", "Checklist didn't load.": "La lista no cargó.", Pass: "Pasa", Fail: "Falla", Reading: "Lectura", "Save answer": "Guardar respuesta", "Pick an answer first.": "Elige una respuesta primero.", "Type an answer first.": "Escribe una respuesta primero.",
  "Add a photo before completing this step.": "Agrega una foto antes de completar este paso.", "Enter the reading before completing this step.": "Escribe la lectura antes de completar este paso.", "Note for this step (optional)": "Nota para este paso (opcional)",
  "Step saved on this phone.": "Paso guardado en este teléfono.", "That step didn't save.": "Ese paso no se guardó.", "Offline. Checklist changes will wait on this phone.": "Sin conexión. Los cambios esperarán en este teléfono.", "Photo attached.": "Foto adjunta.",
  // Photos
  "Add photos": "Agregar fotos", "Take photo": "Tomar foto", "Choose from library": "Elegir de la galería", "Choose photo": "Elegir foto", "Save photos": "Guardar fotos", "Caption (optional)": "Descripción (opcional)", "What's the issue? (required)": "¿Cuál es el problema? (obligatorio)",
  "No photos yet.": "Aún no hay fotos.", "Photos didn't load.": "Las fotos no cargaron.", "Photo didn't save.": "La foto no se guardó.", "A photo didn't save.": "Una foto no se guardó.", "Remove photo": "Quitar foto", "Take a photo or pick several from your library.": "Toma una foto o elige varias de tu galería.",
  "Flag an issue": "Reportar un problema", "Flag an issue with this photo": "Reportar un problema con esta foto", "Flag it": "Reportar", Flag: "Reportar", "Flag this for the office?": "¿Reportar esto a la oficina?", "Mark up": "Marcar", "Mark up photo": "Marcar foto", Undo: "Deshacer", Clear: "Borrar todo", "Save markup": "Guardar marcas",
  "Photo library permission is off.": "El permiso de la galería está apagado.", "The photo couldn't be added.": "No se pudo agregar la foto.",
  // Time clock
  "Clock in": "Entrar", "Clock out": "Salir", "Clock out?": "¿Salir?", "Clocked in": "Entrada marcada", "Clocked in.": "Entrada marcada.", "Clocked out.": "Salida marcada.", "CLOCKED IN": "DENTRO", "CLOCKED OUT": "FUERA", "ON BREAK": "EN DESCANSO",
  "Start break": "Empezar descanso", "End break": "Terminar descanso", "On break.": "En descanso.", "Break over.": "Descanso terminado.", "Break (min)": "Descanso (min)", "Switch job": "Cambiar trabajo", "Switch to this job": "Cambiar a este trabajo", "Switched job.": "Trabajo cambiado.", "Cancel switch": "Cancelar cambio",
  "Not on a job": "Sin trabajo", "No job (shop / travel)": "Sin trabajo (taller / viaje)", "Shop time, driving, errands": "Taller, manejo, mandados", "My time": "Mis horas", "Today's timesheet": "Horas de hoy", "No time recorded today yet.": "Aún no hay horas hoy.",
  "Pick a job below, then tap Clock in.": "Elige un trabajo abajo y toca Entrar.", "This ends your shift. Your manager approves the hours.": "Esto termina tu turno. Tu gerente aprueba las horas.", "Request an edit": "Pedir un cambio", "Tell your manager what to change.": "Dile a tu gerente qué cambiar.",
  "Sent to your manager.": "Enviado a tu gerente.", "Waiting for approval": "Esperando aprobación", Approved: "Aprobado", "The time clock didn't load.": "El reloj de horas no cargó.", "Nobody is clocked in right now.": "Nadie está dentro ahora.",
  // Schedule
  "The schedule didn't load.": "El horario no cargó.", "Offline. Showing the schedule saved on this phone.": "Sin conexión. Mostrando el horario guardado.",
  // Account and alerts
  "Recent alerts": "Alertas recientes", "No alerts yet": "Aún no hay alertas", "Alerts didn't load.": "Las alertas no cargaron.", "Alert me about": "Avisarme de", "Quiet hours": "Horas de silencio", "Silence phone alerts overnight": "Silenciar alertas de noche", "Send test alert": "Enviar alerta de prueba",
  "Push on this phone": "Notificaciones en este teléfono", "Open phone settings": "Abrir ajustes del teléfono", "Privacy policy": "Política de privacidad", Terms: "Términos", "Delete my account": "Borrar mi cuenta", "Type DELETE to confirm": "Escribe DELETE para confirmar",
  "Field tech": "Técnico de campo", "Office staff": "Personal de oficina", "Admin / Owner": "Administrador / Dueño", English: "Inglés", Spanish: "Español",
  // Tasks and chat
  "Add task": "Agregar tarea", "To do": "Por hacer", "Nothing to do. Nice.": "Nada pendiente. ¡Bien!", "What needs to be done?": "¿Qué hay que hacer?", "Tasks didn't load.": "Las tareas no cargaron.", "The task didn't save.": "La tarea no se guardó.", "Delete task?": "¿Borrar tarea?",
  "Message the team": "Mensaje al equipo", "No messages yet. Say hi to the team.": "Aún no hay mensajes. Saluda al equipo.", "Everyone on your team sees this. Customers never do.": "Todo tu equipo ve esto. Los clientes nunca.", "The message didn't send.": "El mensaje no se envió.", "Delete message?": "¿Borrar mensaje?",
  // Estimates (crew)
  "No estimates assigned to you.": "No tienes presupuestos asignados.", "Estimates assigned to you. Add site photos and measurements.": "Presupuestos asignados a ti. Agrega fotos y medidas.", "Estimate didn't load.": "El presupuesto no cargó.", "Offline. Estimates need a connection.": "Sin conexión. Los presupuestos necesitan conexión.",
  // Round 2 screens
  "Your rank": "Tu lugar", "Jobs done": "Trabajos hechos", Hours: "Horas", "Who's on what": "Quién está en qué", "Unlock SPL Field": "Desbloquear SPL Field", Unlock: "Desbloquear", "Locked": "Bloqueado", "Use fingerprint or face to open the app.": "Usa tu huella o cara para abrir la app.",
};

for (const [en, es] of Object.entries(ES_MORE)) if (!(en in ES)) ES[en] = es;
