const {onRequest} = require("firebase-functions/v2/https");
const {defineSecret} = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const {MercadoPagoConfig, Preference} = require("mercadopago");

const MERCADOPAGO_ACCESS_TOKEN = defineSecret("MERCADOPAGO_ACCESS_TOKEN");
const EMAILJS_PUBLIC_KEY = defineSecret("EMAILJS_PUBLIC_KEY");
const EMAILJS_PRIVATE_KEY = defineSecret("EMAILJS_PRIVATE_KEY");

// Manda un mail por EmailJS y devuelve como termino. Nunca lanza.
// "fallido": seguro no salio. "incierto": no hubo respuesta, pudo haber salido.
// La funcion que la use tiene que declarar las dos claves de EmailJS en sus secrets.
async function enviarEmail(templateParams) {
  const publica = (EMAILJS_PUBLIC_KEY.value() || "").trim();
  const privada = (EMAILJS_PRIVATE_KEY.value() || "").trim();
  if (!publica || !privada) return {estado: "fallido", error: "Falta el secreto EMAILJS_PUBLIC_KEY o EMAILJS_PRIVATE_KEY"};
  try {
    const res = await fetch("https://api.emailjs.com/api/v1.0/email/send", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        service_id: "delamatriz",
        template_id: "template_no31o7y",
        user_id: publica,
        accessToken: privada,
        template_params: templateParams
      })
    });
    if (res.ok) return {estado: "enviado"};
    const detalle = await res.text().catch(() => "");
    return {estado: "fallido", error: ("EmailJS " + res.status + ": " + detalle).slice(0, 300)};
  } catch (error) {
    return {estado: "incierto", error: "Sin respuesta de EmailJS: " + error.message};
  }
}

exports.helloWorld = onRequest({region: "southamerica-east1"}, (request, response) => {
  logger.info("Hola desde De La Matriz!");
  response.send("Cloud Function funcionando correctamente - De La Matriz");
});

exports.crearPreferenciaPago = onRequest(
  {region: "southamerica-east1", secrets: [MERCADOPAGO_ACCESS_TOKEN], cors: true},
  async (request, response) => {
    try {
      const {titulo, precio, caseId, actuacionId} = request.body;
      if (!titulo || !precio) {
        response.status(400).send({error: "Faltan datos: titulo y precio son obligatorios"});
        return;
      }
      const client = new MercadoPagoConfig({accessToken: MERCADOPAGO_ACCESS_TOKEN.value().trim()});
      const preference = new Preference(client);
      const result = await preference.create({
        body: {
          items: [{
            title: titulo,
            quantity: 1,
            unit_price: Number(precio),
            currency_id: "UYU"
          }],
          back_urls: {
            success: "https://sistema-consultoria-asesoramiento.onrender.com/?status=approved",
            failure: "https://sistema-consultoria-asesoramiento.onrender.com/?status=rejected",
            pending: "https://sistema-consultoria-asesoramiento.onrender.com/?status=pending"
          },
          external_reference: (caseId || "") + "|" + (actuacionId || ""),
          statement_descriptor: "DE LA MATRIZ"
        }
      });
      logger.info("Preferencia creada:", result.id);
      response.send({
        preferenceId: result.id,
        initPoint: result.init_point,
        sandboxInitPoint: result.sandbox_init_point
      });
    } catch (error) {
      logger.error("Error creando preferencia:", error);
      response.status(500).send({error: error.message});
    }
  }
);

// Estados en los que la actuacion ya paso por el pago: un aviso repetido no la hace retroceder.
const ESTADOS_POSTERIORES_AL_PAGO = ["pago_confirmado", "en_proceso", "entregada", "completada"];

// Confirma el pago y, en la misma transaccion, reserva el aviso al arquitecto (aviso_pago.estado
// "enviando"). Asi, si llegan notificaciones repetidas o simultaneas, solo una manda el mail.
// Devuelve los datos para el aviso, o null si no hay que mandarlo.
async function confirmarPago(admin, casoRef, actRef, paymentId) {
  return admin.firestore().runTransaction(async (tx) => {
    const casoSnap = await tx.get(casoRef);
    const actSnap = await tx.get(actRef);
    if (!casoSnap.exists || !actSnap.exists) {
      throw new Error("Pago aprobado " + paymentId + " sin caso o actuacion: " + actRef.path);
    }
    const caso = casoSnap.data();
    const act = actSnap.data();
    const ahora = admin.firestore.FieldValue.serverTimestamp();
    const reserva = {estado: "enviando", payment_id: paymentId, fecha: ahora};

    if (act.payment_id) {
      if (act.payment_id !== paymentId) {
        logger.error("Segundo pago aprobado para la misma actuacion, revisar:", actRef.path, "pago:", paymentId);
        return null;
      }
      // Notificacion repetida: solo se reintenta el aviso si EmailJS lo habia rechazado.
      if (act.aviso_pago?.estado !== "fallido") return null;
      tx.update(actRef, {aviso_pago: reserva});
      return {caso, act};
    }

    const cambios = {
      pago_usuario: "pagado",
      fecha_pago: ahora,
      payment_id: paymentId,
      aviso_pago: reserva
    };
    if (!ESTADOS_POSTERIORES_AL_PAGO.includes(act.estado)) {
      cambios.estado = "pago_confirmado";
      tx.update(casoRef, {estado: "PAGADA"});
    }
    tx.update(actRef, cambios);
    return {caso, act};
  });
}

// Manda el aviso y devuelve como termino. Nunca lanza: el pago ya quedo confirmado.
// Un aviso "fallido" se puede reintentar; uno "incierto" no, para no duplicarlo.
async function avisarPagoAlArquitecto(db, {caso, act}) {
  let email;
  try {
    if (!caso.arquitecto_asignado) return {estado: "sin_arquitecto"};
    const arqSnap = await db.doc("Usuarios/" + caso.arquitecto_asignado).get();
    email = arqSnap.exists ? arqSnap.data().email : "";
    if (!email) return {estado: "fallido", error: "El arquitecto no tiene perfil o email"};
  } catch (error) {
    return {estado: "fallido", error: "No se pudo leer el arquitecto: " + error.message};
  }
  return enviarEmail({
    asunto: "Nuevo pago recibido - De La Matriz",
    mensaje: "Hola " + (caso.arquitecto_nombre || "") + ", se confirmó un pago.\n\nUsuario: " + (caso.usuario_nombre || "-") +
      "\nServicio: " + (act.nombre_servicio || "-") + "\nInmueble: " + (caso.direccion_inmueble || "-") +
      "\n\nYa podés comenzar a trabajar en la actuación.",
    destinatario: email
  });
}

exports.webhookMercadoPago = onRequest(
  {region: "southamerica-east1", secrets: [MERCADOPAGO_ACCESS_TOKEN, EMAILJS_PUBLIC_KEY, EMAILJS_PRIVATE_KEY], cors: true},
  async (request, response) => {
    try {
      const {type, data} = request.body;
      if (type !== "payment") {
        response.send({ok: true, ignored: true});
        return;
      }
      const paymentId = data?.id;
      if (!paymentId) {
        response.status(400).send({error: "No payment id"});
        return;
      }
      const client = new MercadoPagoConfig({accessToken: MERCADOPAGO_ACCESS_TOKEN.value().trim()});
      const paymentRes = await fetch("https://api.mercadopago.com/v1/payments/" + paymentId, {
        headers: {"Authorization": "Bearer " + MERCADOPAGO_ACCESS_TOKEN.value().trim()}
      });
      if (paymentRes.status === 404) {
        logger.warn("Pago inexistente en MercadoPago:", paymentId);
        response.send({ok: true, ignored: true});
        return;
      }
      // Con un error se responde 500, para que MercadoPago vuelva a notificar y no se pierda el pago.
      if (!paymentRes.ok) throw new Error("MercadoPago respondio " + paymentRes.status + " al consultar el pago " + paymentId);
      const payment = await paymentRes.json();
      logger.info("Payment status:", payment.status, "external_reference:", payment.external_reference);
      if (payment.status === "approved" && payment.external_reference) {
        const parts = payment.external_reference.split("|");
        const caseId = parts[0];
        const actuacionId = parts[1];
        if (caseId && actuacionId) {
          const admin = require("firebase-admin");
          if (!admin.apps.length) admin.initializeApp();
          const db = admin.firestore();
          const ESTUDIO_ID = "DWo8vQwXQ1ScnLc015zU";
          const casoRef = db.doc("Estudios/" + ESTUDIO_ID + "/Casos/" + caseId);
          const actRef = db.doc("Estudios/" + ESTUDIO_ID + "/Casos/" + caseId + "/Actuaciones/" + actuacionId);
          const datosAviso = await confirmarPago(admin, casoRef, actRef, String(paymentId));
          logger.info("Pago confirmado para caso:", caseId, "actuacion:", actuacionId, "avisar:", !!datosAviso);
          if (datosAviso) {
            const aviso = await avisarPagoAlArquitecto(db, datosAviso);
            if (aviso.estado === "enviado") logger.info("Aviso de pago enviado:", actuacionId);
            else logger.error("Aviso de pago no enviado:", actuacionId, aviso.estado, aviso.error || "");
            await actRef.update({
              aviso_pago: {...aviso, payment_id: String(paymentId), fecha: admin.firestore.FieldValue.serverTimestamp()}
            }).catch((error) => logger.error("No se pudo registrar el aviso de pago:", actuacionId, error));
          }
        }
      }
      response.send({ok: true, status: payment.status});
    } catch (error) {
      logger.error("Error webhook:", error);
      response.status(500).send({error: error.message});
    }
  }
);
exports.alertar48hs = require('firebase-functions/v2/scheduler').onSchedule({
  schedule: 'every 60 minutes',
  timeZone: 'America/Montevideo',
  region: 'southamerica-east1',
  secrets: [EMAILJS_PUBLIC_KEY, EMAILJS_PRIVATE_KEY]
}, async () => {
  const admin = require('firebase-admin');
  if (!admin.apps.length) admin.initializeApp();
  const db = admin.firestore();
  const ESTUDIO_ID = 'DWo8vQwXQ1ScnLc015zU';
  const ahora = Date.now();
  const limite = ahora - 48 * 60 * 60 * 1000;
  const casosSnap = await db.collection('Estudios').doc(ESTUDIO_ID).collection('Casos').get();
  for (const casoDoc of casosSnap.docs) {
    const actuacionesSnap = await casoDoc.ref.collection('Actuaciones').get();
    for (const actDoc of actuacionesSnap.docs) {
      const act = actDoc.data();
      if (act.estado === 'pago_confirmado' && act.fecha && act.fecha.toMillis() < limite && !act.alerta_48hs_enviada) {
        const caso = casoDoc.data();
        const msg = 'ALERTA 48hs sin atender. Servicio: ' + (act.nombre_servicio||'') + '. Inmueble: ' + (caso.direccion_inmueble||'') + '. Usuario: ' + (caso.usuario_nombre||'') + '. Caso ID: ' + casoDoc.id;
        const envio = await enviarEmail({ asunto: 'ALERTA: Actuacion sin atender 48hs', mensaje: msg, destinatario: 'delamatriz@gmail.com' });
        if (envio.estado === 'enviado') {
          await actDoc.ref.update({ alerta_48hs_enviada: true }).catch((error) => logger.error('Alerta 48hs enviada pero sin registrar:', actDoc.id, error));
        } else {
          // Sin marcar: se vuelve a intentar en la proxima corrida.
          logger.error('Alerta 48hs no enviada:', actDoc.id, envio.estado, envio.error);
        }
        // EmailJS acepta un envio por segundo.
        await new Promise((resolve) => setTimeout(resolve, 1100));
      }
    }
  }
});
