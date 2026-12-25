import { effectiveCollaborationStatus, type CollaborationPanel as Panel, type CollaborationProgress } from "@onepix/domain";
import type { Translate } from "../../localization/core.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { useWorkspaceClient } from "../../workspace-client.js";

type Receipt = Omit<CollaborationProgress, "task" | "advice" | "sources">;

export function reportTitle(report: Receipt, t: Translate) {
  return [t(`conversation.collaboration.role.${report.role}`), t(`conversation.collaboration.round.${report.round}`),
    t(`conversation.collaboration.status.${report.status}`)].join(" · ");
}

export function reportFacts(report: Receipt, t: Translate, format:(n:number)=>string) {
  const items:string[] = [];
  if (report.peers?.length) items.push(t("conversation.collaboration.peers", {
    roles:report.peers.map(role=>t(`conversation.collaboration.role.${role}`)).join(", "),
  }));
  if (report.skill) items.push(t("conversation.collaboration.skill") + " · " + report.skill);
  if (report.tools.length) items.push(t("conversation.collaboration.tools") + " · " + report.tools.join(", "));
  if (report.input_tokens !== undefined) items.push(t("workspace.resource.inputTokens") + " " + format(report.input_tokens));
  if (report.output_tokens !== undefined) items.push(t("workspace.resource.outputTokens") + " " + format(report.output_tokens));
  return items;
}

function previousReports(panel:Panel, report:CollaborationProgress, byAction:Map<string,Panel>) {
  const history:Panel[] = [];
  let before = panel.first.sequence;
  let previous = report.reply_to;
  while (previous) {
    const prior = byAction.get(previous);
    if (!prior || prior.first.sequence >= before || prior.first.task_session_id !== panel.first.task_session_id) break;
    const reports = prior.reports.filter(item=>item.role===report.role);
    if (!reports.length) break;
    history.push({...prior,reports});
    before = prior.first.sequence;
    previous = reports.find(item=>item.reply_to)?.reply_to;
  }
  return history.reverse();
}

const tones = {queued:"idle", running:"ongoing", succeeded:"done", failed:"error", cancelled:"warning", interrupted:"warning"} as const;
const pending = (report:Receipt) => report.status==="queued" || report.status==="running";

export function CollaborationCard({panel,byAction,active,cancelled,onDraft,stop}: {
  panel:Panel; byAction:Map<string,Panel>; active:boolean; cancelled:boolean;
  onDraft:(prefix:string)=>void; stop:{label:string;run:()=>void} | undefined;
}) {
  const {t,locale}=useI18n();
  const Chat=useWorkspaceClient().chat;
  const format=new Intl.NumberFormat(locale).format;
  const source=panel.first.creation!;
  const action=source.action_event_id!;
  const live=active && (!panel.parentStatus || panel.parentStatus==="running");
  const reports=panel.reports.map(report=>({...report,
    status:effectiveCollaborationStatus(report.status,live,panel.parentStatus==="cancelled" || cancelled),
  }));
  const total=reports.length;
  const done=reports.filter(report=>!pending(report)).length;
  const issues=done-reports.filter(report=>report.status==="succeeded").length;
  const title=[t("conversation.collaboration.title",{done,total}),issues && t("conversation.collaboration.issues",{count:issues})]
    .filter(Boolean).join(" · ");
  return <Chat.Disclosure className="conversation-collaboration" title={title} initiallyOpen running={done<total}
    state={done<total?"ongoing":issues?"warning":"done"}>
    <div className="collaboration-team">
      <div className="collaboration-meta">
        <Chat.Tag tone="neutral">{t(`skill.stage.${source.stage}`)}</Chat.Tag>
        <span>{t("creation.process.revision",{value:source.document_revision})}</span>
        {reports.some(item=>item.reply_to) && <Chat.Tag tone="info">{t("conversation.collaboration.follow")}</Chat.Tag>}
        {done<total && stop && <Chat.Button size="sm" onClick={stop.run}>{stop.label}</Chat.Button>}
      </div>
      {reports.map(report=>{
        const role=t(`conversation.collaboration.role.${report.role}`);
        const thread=t("conversation.collaboration.history",{role});
        const facts=reportFacts(report,t,format);
        if (report.elapsed_ms!==undefined) facts.push(format(report.elapsed_ms)+" ms");
        return <Chat.Disclosure className="collaboration-role" key={report.role+report.round} title={reportTitle(report,t)}
          initiallyOpen={false} state={tones[report.status]} running={report.status==="running"}>
          <div className="collaboration-report">
            <p>{report.task}</p>
            {report.advice && <p className="collaboration-advice">{report.advice}</p>}
            {!!report.sources?.length && <div className="collaboration-meta">
              {t("conversation.collaboration.sources")}
              {report.sources.map((source,index)=><Chat.Tag key={index}>{source}</Chat.Tag>)}
            </div>}
            {!!facts.length && <div className="collaboration-meta">{facts.map(fact=><span key={fact}>{fact}</span>)}</div>}
            {report.reply_to && byAction.get(report.reply_to)?.reports.some(item=>item.role===report.role) &&
              <Chat.Disclosure className="collaboration-thread" title={thread} state="idle">
              <div role="region" aria-label={thread}>
                {previousReports(panel,report,byAction).flatMap(prior=>prior.reports.map(item=>
                  <div key={prior.first.event_id+item.round}>
                    <small>{reportTitle(item,t)}</small>
                    <p>{item.task}</p>
                    {item.advice && <p className="collaboration-advice">{item.advice}</p>}
                  </div>))}
              </div>
            </Chat.Disclosure>}
            <div className="collaboration-meta">
              {byAction.get(action)===panel && report.status==="succeeded" && !!report.advice?.trim() &&
                <Chat.Button size="sm" onClick={()=>onDraft(`@${report.role}#${action} `)}>
                {t("conversation.collaboration.ask",{role})}
              </Chat.Button>}
              <Chat.Button size="sm" onClick={()=>onDraft(t("conversation.collaboration.draft",{role,task:report.task}))}>
                {t("conversation.collaboration.feedback")}
              </Chat.Button>
            </div>
          </div>
        </Chat.Disclosure>;
      })}
    </div>
  </Chat.Disclosure>;
}
