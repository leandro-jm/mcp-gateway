import { defineMessages } from '../messages';

/** Human approval of calls covered by a `require_approval` rule (ADR-031). */
export const approval = defineMessages('approval', {
  en: {
    'approval.withEventHint': '{message} {hint}',
    'approval.eventHint': 'Instead of calling again to check, you can subscribe to the {event} event with approvalId {approvalId} to learn when it is decided.',
    'approval.required':
      '{tool} needs human approval and was not executed. Ask {approver} to review and approve it at {url} (valid until {expiresAt}), then call the tool again with exactly the same arguments.',
    'approval.stillPending':
      '{tool} is still waiting for approval from {approver} at {url} (valid until {expiresAt}). Call it again with the same arguments once it is approved.',
    'approval.rejected': 'The approval for {tool} with these arguments was rejected. Do not retry without talking to the user.',
    'approval.expired': 'The approval request for {tool} expired before it was used. Calling again opens a new request.',
    'approval.unavailableService': '{tool} needs approval by the user it acts for, and a service account has nobody to approve it. The call was denied.',
    'approval.unavailableReplay': '{tool} needs human approval, which a replay cannot get. The call was denied.',
    'approval.unavailableHere': '{tool} needs approval by {approver}, which cannot be given here. The call was denied.',
    'approval.stepNotCovered': 'Step {step} needs human approval that the composite tool does not carry. The call was denied.',
    'approval.tooManyPending': 'Too many approval requests are pending for this user (limit {max}). Wait for them to be decided or to expire.',
    'approval.approverSelf': 'the user',
    'approval.approverRole': 'someone with the {role} role',
  },
  'pt-BR': {
    'approval.withEventHint': '{message} {hint}',
    'approval.eventHint': 'Em vez de chamar de novo para conferir, você pode assinar o evento {event} com approvalId {approvalId} para saber quando ele for decidido.',
    'approval.required':
      '{tool} precisa de aprovação humana e não foi executada. Peça a {approver} que revise e aprove em {url} (válido até {expiresAt}) e depois chame a tool de novo com exatamente os mesmos argumentos.',
    'approval.stillPending':
      '{tool} ainda aguarda a aprovação de {approver} em {url} (válido até {expiresAt}). Chame de novo com os mesmos argumentos depois de aprovada.',
    'approval.rejected': 'A aprovação de {tool} com estes argumentos foi rejeitada. Não tente de novo sem falar com o usuário.',
    'approval.expired': 'O pedido de aprovação de {tool} expirou antes de ser usado. Uma nova chamada abre um novo pedido.',
    'approval.unavailableService': '{tool} precisa da aprovação do usuário em nome de quem age, e uma conta de serviço não tem quem aprove. A chamada foi negada.',
    'approval.unavailableReplay': '{tool} precisa de aprovação humana, que um replay não consegue obter. A chamada foi negada.',
    'approval.unavailableHere': '{tool} precisa da aprovação de {approver}, que não pode ser dada aqui. A chamada foi negada.',
    'approval.stepNotCovered': 'O passo {step} precisa de uma aprovação humana que a tool composta não carrega. A chamada foi negada.',
    'approval.tooManyPending': 'Há pedidos de aprovação pendentes demais para este usuário (limite {max}). Aguarde que sejam decididos ou expirem.',
    'approval.approverSelf': 'o usuário',
    'approval.approverRole': 'alguém com o papel {role}',
  },
  es: {
    'approval.withEventHint': '{message} {hint}',
    'approval.eventHint': 'En lugar de llamar de nuevo para comprobar, puede suscribirse al evento {event} con approvalId {approvalId} para saber cuándo se decide.',
    'approval.required':
      '{tool} necesita aprobación humana y no se ejecutó. Pida a {approver} que la revise y apruebe en {url} (válido hasta {expiresAt}) y luego llame a la herramienta de nuevo con exactamente los mismos argumentos.',
    'approval.stillPending':
      '{tool} sigue esperando la aprobación de {approver} en {url} (válido hasta {expiresAt}). Llámela de nuevo con los mismos argumentos cuando esté aprobada.',
    'approval.rejected': 'La aprobación de {tool} con estos argumentos fue rechazada. No lo intente de nuevo sin hablar con el usuario.',
    'approval.expired': 'La solicitud de aprobación de {tool} expiró antes de usarse. Una nueva llamada abre una nueva solicitud.',
    'approval.unavailableService': '{tool} necesita la aprobación del usuario en cuyo nombre actúa, y una cuenta de servicio no tiene quién la apruebe. La llamada fue denegada.',
    'approval.unavailableReplay': '{tool} necesita aprobación humana, que un replay no puede obtener. La llamada fue denegada.',
    'approval.unavailableHere': '{tool} necesita la aprobación de {approver}, que no se puede dar aquí. La llamada fue denegada.',
    'approval.stepNotCovered': 'El paso {step} necesita una aprobación humana que la herramienta compuesta no lleva. La llamada fue denegada.',
    'approval.tooManyPending': 'Hay demasiadas solicitudes de aprobación pendientes para este usuario (límite {max}). Espere a que se decidan o expiren.',
    'approval.approverSelf': 'el usuario',
    'approval.approverRole': 'alguien con el rol {role}',
  },
});
