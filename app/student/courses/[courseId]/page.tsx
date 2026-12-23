"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Icon } from "@iconify/react";
import { useI18n } from "@/hooks/useI18n";
import { useGlobalSettings } from "@/contexts/GlobalSettingsContext";
import { formatScoreValue } from "@/lib/score-input";
import { notifStyleFor } from "@/lib/student-notification-style";
import { getNotificationHeadline, getNotificationMessage } from "@/lib/notification-display";
import {
  studentService,
  type AttendanceRecordData,
  type AssignmentScore,
  type ExamScoreData,
  type MyStudentCourseResponse,
  type StudentCourseGroup,
} from "@/services/student.service";
import userNotificationService, { type UserNotificationItem } from "@/services/user-notification.service";
import { getMyExamSeats, type MyExamSeat } from "@/services/examSeat.service";
import { CourseCoverImage, courseCoverFallback } from "@/components/course";
import LeaveTab from "./LeaveTab";
import { ATTENDANCE_SOURCE_LABEL } from "@/services/leaveRequest.service";

// ─── tabs ─────────────────────────────────────────────────────────────────────

const tabKeys = ["Overview", "Scores", "Attendance", "Leave", "ExamSeats", "Updates"] as const;
type TabKey = (typeof tabKeys)[number];
type ScoreCategoryKey = "all" | "lab" | "homework" | "quiz" | "group" | "weekly" | "exams" | "bonus";

const TAB_MAP: Record<string, TabKey> = {
  Overview: "Overview", Scores: "Scores", Attendance: "Attendance", Leave: "Leave", ExamSeats: "ExamSeats", Updates: "Updates",
  leave: "Leave", attendance: "Attendance", scores: "Scores", overview: "Overview", updates: "Updates",
};

// ─── utils ────────────────────────────────────────────────────────────────────

function fmt(value: string | null | undefined, opts?: Intl.DateTimeFormatOptions) {
  if (!value) return "-";
  const defaults: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" };
  return new Date(value).toLocaleString("th-TH", { ...defaults, ...opts });
}

function bonusDateKey(value: string | null | undefined) {
  if (!value) return "unknown";
  const date = new Date(value);
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

const ATTEND_BADGE: Record<string, string> = {
  present: "cg-badge-success",
  late: "cg-badge-warning",
  leave: "cg-badge-info",
  absent: "cg-badge-danger",
};
const ATTEND_STATUS_TH: Record<string, string> = {
  present: "มาเรียน", late: "สาย", leave: "ลา", absent: "ขาดเรียน",
};

function examTypeTH(type: string, component: string) {
  const t = type === "midterm" ? "กลางภาค" : "ปลายภาค";
  const c = component === "lab" ? "(ปฏิบัติ)" : "(บรรยาย)";
  return `${t} ${c}`;
}

function displayScore(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? formatScoreValue(value) : "-";
}

function scoreTone(pct: number | null): string {
  if (pct == null) return "var(--cg-text-3)";
  if (pct >= 80) return "var(--cg-success)";
  if (pct >= 60) return "var(--cg-warning)";
  return "var(--cg-danger)";
}

function studentGroupTypeLabel(group: StudentCourseGroup) {
  if (group.group_type === "permanent") return "กลุ่มโปรเจกต์";
  if (group.week_number != null) return `กลุ่มสัปดาห์ที่ ${group.week_number}`;
  return "กลุ่มสัปดาห์";
}

function shouldHideGroupAssignment(a: AssignmentScore) {
  const isGroupAssignment = a.type === "permanent_group" || a.type === "weekly_group";
  return isGroupAssignment && !a.group_info;
}

// ─── rows ─────────────────────────────────────────────────────────────────────

function ScoreBar({ score, max }: { score: number | null | undefined; max: number }) {
  const pct = score != null && max > 0 ? Math.round((score / max) * 100) : null;
  const tone = scoreTone(pct);
  return (
    <span className="mt-1.5 flex items-center gap-2.5">
      <span className="cg-progress flex-1">
        <i style={{ width: pct != null ? `${Math.min(pct, 100)}%` : "0%", background: tone }} />
      </span>
      <span className="cg-mono shrink-0 text-xs font-medium" style={{ color: tone }}>
        {displayScore(score)}/{displayScore(max)}
      </span>
    </span>
  );
}

type AssignmentProgress = "graded" | "partial" | "pending";
type ScoreStatusFilter = "all" | "graded" | "waiting";

const SUB_ITEM_PREVIEW_LIMIT = 6;
const WAITING_HATCH = "repeating-linear-gradient(135deg, var(--cg-text-3) 0 2px, transparent 2px 5px)";

function isScoreNumber(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function percentOf(part: number, whole: number) {
  return whole > 0 ? (part / whole) * 100 : 0;
}

// backend ตั้ง status "graded" เมื่อตรวจครบเท่านั้น งานที่มีข้อย่อยแต่ตรวจยังไม่ครบจะได้ "pending"
// พร้อม score ของข้อที่ตรวจแล้ว (และนับเข้าคะแนนรวมรายวิชาแล้ว) จึงต้องแยกเป็นสถานะ partial
function assignmentProgress(a: AssignmentScore): AssignmentProgress {
  if (a.status === "graded") return "graded";
  return isScoreNumber(a.score) ? "partial" : "pending";
}

function ungradedSubItemMax(a: AssignmentScore) {
  return (a.sub_items ?? [])
    .filter((si) => !isScoreNumber(si.score))
    .reduce((sum, si) => sum + (si.max_score || 0), 0);
}

// คะแนนเต็มของส่วนที่ยังรอตรวจ ใช้วาดส่วนลายขีดในแถบคะแนน
function assignmentWaitingMax(a: AssignmentScore) {
  const progress = assignmentProgress(a);
  if (progress === "pending") return a.max_score;
  if (progress === "partial") return ungradedSubItemMax(a);
  return 0;
}

function matchesStatusFilter(a: AssignmentScore, filter: ScoreStatusFilter) {
  if (filter === "all") return true;
  const progress = assignmentProgress(a);
  return filter === "graded" ? progress === "graded" : progress !== "graded";
}

function SplitScoreBar({ earned, waiting, max, tone }: { earned: number; waiting: number; max: number; tone: string }) {
  const earnedPct = Math.min(percentOf(earned, max), 100);
  const waitingPct = Math.min(percentOf(waiting, max), 100 - earnedPct);
  return (
    <span className="cg-progress flex" aria-hidden="true">
      <i style={{ width: `${earnedPct}%`, background: tone, borderRadius: 0, flexShrink: 0 }} />
      {waitingPct > 0 && (
        <i style={{ width: `${waitingPct}%`, background: WAITING_HATCH, opacity: 0.55, borderRadius: 0, flexShrink: 0 }} />
      )}
    </span>
  );
}

function AssignmentRow({ a, expanded, onToggle }: { a: AssignmentScore; expanded: boolean; onToggle: () => void }) {
  const [showAllSubs, setShowAllSubs] = useState(false);
  const [pendingFirst, setPendingFirst] = useState(false);

  const subItems = a.sub_items ?? [];
  const hasSubItems = subItems.length > 0;
  const progress = assignmentProgress(a);
  const score = isScoreNumber(a.score) ? a.score : null;
  const waiting = progress === "partial" ? ungradedSubItemMax(a) : 0;
  // งานที่ตรวจไม่ครบเทียบสีกับคะแนนเต็มของข้อที่ตรวจแล้ว ไม่งั้น 20/30 จะดูเหมือนทำได้ไม่ดีทั้งที่ยังตรวจไม่จบ
  const tone = scoreTone(score == null ? null : Math.round(percentOf(score, a.max_score - waiting)));
  const gradedSubCount = subItems.filter((si) => isScoreNumber(si.score)).length;
  const groupName = a.is_group_assignment && a.group_info ? a.group_info.name : "";
  const partialText = progress !== "partial"
    ? ""
    : hasSubItems
      ? `ตรวจแล้ว ${gradedSubCount} จาก ${subItems.length} ข้อ${waiting > 0 ? ` รออีก ${displayScore(waiting)} คะแนน` : ""}`
      : "ตรวจแล้วบางส่วน";
  const graderLine = a.grader
    ? [
        progress === "graded" ? `ตรวจโดย ${a.grader}` : `ตรวจล่าสุดโดย ${a.grader}`,
        a.graded_at ? `เมื่อ ${fmt(a.graded_at)}` : "",
        a.graded_via === "queue" ? "ผ่านการจองคิว" : "",
      ].filter(Boolean).join(" ")
    : "";
  const canExpand = hasSubItems || Boolean(graderLine);

  // sort ของ JS เป็น stable จึงยังเรียงตามลำดับข้อภายในกลุ่มเดียวกัน
  const orderedSubs = pendingFirst
    ? [...subItems].sort((x, y) => Number(isScoreNumber(x.score)) - Number(isScoreNumber(y.score)))
    : subItems;
  const hasMoreSubs = orderedSubs.length > SUB_ITEM_PREVIEW_LIMIT;
  const shownSubs = showAllSubs || !hasMoreSubs ? orderedSubs : orderedSubs.slice(0, SUB_ITEM_PREVIEW_LIMIT);
  const canSortPendingFirst = hasMoreSubs && gradedSubCount > 0 && gradedSubCount < subItems.length;

  return (
    <>
      <button
        type="button"
        className="cg-row"
        onClick={canExpand ? onToggle : undefined}
        aria-expanded={canExpand ? expanded : undefined}
        style={canExpand ? undefined : { cursor: "default" }}
      >
        <span className="cg-row-body flex flex-col gap-1.5">
          <span className="flex items-start gap-2.5">
            <span
              className="cg-row-title min-w-0 flex-1"
              style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}
            >
              {a.title}
            </span>
            {score != null ? (
              <span className="cg-mono shrink-0 text-[15px] font-semibold leading-6" style={{ color: tone }}>
                {displayScore(score)}
                <small className="text-xs font-medium" style={{ color: "var(--cg-text-2)" }}>/{displayScore(a.max_score)}</small>
              </span>
            ) : (
              <span className="cg-badge cg-badge-neutral shrink-0">รอตรวจ</span>
            )}
          </span>
          {score != null && <SplitScoreBar earned={score} waiting={waiting} max={a.max_score} tone={tone} />}
          {partialText && <span className="text-xs" style={{ color: "var(--cg-warning)" }}>{partialText}</span>}
          {groupName && <span className="text-xs" style={{ color: "var(--cg-text-2)" }}>{groupName}</span>}
          {a.comment && (
            <span className="block rounded-xl px-2.5 py-2 text-xs leading-relaxed" style={{ background: "var(--cg-fill)", color: "var(--cg-text-2)" }}>
              {a.comment}
            </span>
          )}
        </span>
        {hasSubItems && (
          <Icon
            icon="solar:alt-arrow-down-linear"
            className="cg-chevron"
            width={15}
            height={15}
            style={{ transform: expanded ? "rotate(180deg)" : undefined, transition: "transform .18s" }}
          />
        )}
      </button>

      {canExpand && expanded && (
        <div className="flex flex-col gap-2.5 px-3.5 pb-3.5 pt-3" style={{ background: "var(--cg-fill)" }}>
          {hasSubItems && (
            <>
              <div className="flex flex-col gap-1.5">
                <span className="text-xs" style={{ color: "var(--cg-text-2)" }}>
                  ตรวจแล้ว {gradedSubCount} จาก {subItems.length} ข้อ
                </span>
                <span className="flex gap-[3px]" aria-hidden="true">
                  {subItems.map((si) => (
                    <i
                      key={si.id}
                      className="block h-1.5 flex-1 rounded-full"
                      style={{
                        background: isScoreNumber(si.score)
                          ? scoreTone(Math.round(percentOf(si.score, si.max_score)))
                          : "var(--cg-fill-strong)",
                      }}
                    />
                  ))}
                </span>
              </div>

              {canSortPendingFirst && (
                <div className="grid grid-cols-2 gap-1 rounded-[10px] p-[3px]" style={{ background: "var(--cg-surface)" }}>
                  {([false, true] as const).map((value) => {
                    const active = pendingFirst === value;
                    return (
                      <button
                        key={String(value)}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setPendingFirst(value)}
                        className="min-h-9 rounded-lg text-xs"
                        style={active
                          ? { background: "var(--cg-fill-strong)", color: "var(--cg-text)", fontWeight: 600 }
                          : { color: "var(--cg-text-2)" }}
                      >
                        {value ? "ยังไม่ตรวจขึ้นก่อน" : "ตามลำดับข้อ"}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex flex-col gap-1.5">
                {shownSubs.map((si) => {
                  const subGraded = isScoreNumber(si.score);
                  const subMeta = subGraded
                    ? [si.grader, si.graded_at ? fmt(si.graded_at) : ""].filter(Boolean).join(" ") || "ตรวจแล้ว"
                    : "ยังไม่ได้ตรวจ";
                  return (
                    <div key={si.id} className="flex items-center justify-between gap-3 rounded-xl px-3 py-2" style={{ background: "var(--cg-surface)" }}>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13px] font-medium" style={{ overflowWrap: "anywhere" }}>{si.name}</span>
                        <span className="block text-xs" style={{ color: "var(--cg-text-2)" }}>{subMeta}</span>
                      </span>
                      <span
                        className="cg-mono shrink-0 text-[13px] font-semibold"
                        style={{ color: subGraded ? scoreTone(Math.round(percentOf(si.score as number, si.max_score))) : "var(--cg-text-2)" }}
                      >
                        {displayScore(si.score)}
                        <small className="font-medium" style={{ color: "var(--cg-text-2)" }}>/{displayScore(si.max_score)}</small>
                      </span>
                    </div>
                  );
                })}
              </div>

              {hasMoreSubs && (
                <button
                  type="button"
                  onClick={() => setShowAllSubs((v) => !v)}
                  className="min-h-11 rounded-xl text-[13px]"
                  style={{ border: "1px solid var(--cg-line)", color: "var(--cg-accent)" }}
                >
                  {showAllSubs ? "ย่อรายการ" : `ดูอีก ${orderedSubs.length - SUB_ITEM_PREVIEW_LIMIT} ข้อ`}
                </button>
              )}
            </>
          )}
          {graderLine && <span className="text-xs" style={{ color: "var(--cg-text-2)" }}>{graderLine}</span>}
        </div>
      )}
    </>
  );
}

function ExamRow({ e }: { e: ExamScoreData }) {
  const graded = e.score != null && !e.is_absent;
  return (
    <div className="cg-row items-start">
      <span className="cg-row-ico mt-0.5" style={graded ? { background: "var(--cg-info-soft)", color: "var(--cg-info)" } : undefined}>
        <Icon icon="solar:diploma-linear" width={17} height={17} />
      </span>
      <span className="cg-row-body">
        <span className="cg-row-title flex items-center gap-2">
          {examTypeTH(e.exam_type, e.component)}
          {e.is_absent && <span className="cg-badge cg-badge-neutral">ขาดสอบ</span>}
        </span>
        {graded
          ? <ScoreBar score={e.score} max={e.max_score} />
          : <span className="cg-row-sub">{e.is_absent ? `ไม่ได้เข้าสอบ คะแนนเต็ม ${displayScore(e.max_score)}` : "ยังไม่มีคะแนน"}</span>}
        {graded && e.class_average != null && (
          <span className="cg-row-sub">ค่าเฉลี่ยกลุ่ม {displayScore(e.class_average)} จาก {displayScore(e.max_score)}</span>
        )}
        {e.grader && <span className="cg-row-sub">ตรวจโดย {e.grader}{e.graded_at ? ` เมื่อ ${fmt(e.graded_at)}` : ""}</span>}
        {e.comment && (
          <span className="cg-row-sub mt-1.5 block rounded-xl px-2.5 py-2" style={{ background: "var(--cg-fill)" }}>
            {e.comment}
          </span>
        )}
      </span>
    </div>
  );
}

function AttendanceRow({ record }: { record: AttendanceRecordData }) {
  const badge = ATTEND_BADGE[record.status] ?? "cg-badge-neutral";
  const label = ATTEND_STATUS_TH[record.status] ?? record.status;
  return (
    <div className="cg-row">
      <span className="cg-row-body">
        <span className="cg-row-title">{record.session_title}</span>
        <span className="cg-row-sub">
          {fmt(record.date, { day: "numeric", month: "short", year: "numeric" })}
          {record.check_in_time ? ` เวลา ${fmt(record.check_in_time, { hour: "2-digit", minute: "2-digit", day: undefined, month: undefined, year: undefined })} น.` : ""}
        </span>
        {record.note && <span className="cg-row-sub">{record.note}</span>}
      </span>
      <span className="flex flex-col items-end gap-1">
        <span className={`cg-badge ${badge}`}>{label}</span>
        {record.status_source && record.status_source !== "system" && record.status_source !== "checkin" && (
          <span className="flex items-center gap-1 text-[10px] font-light" style={{ color: "var(--cg-text-3)" }}>
            <Icon icon={ATTENDANCE_SOURCE_LABEL[record.status_source]?.icon ?? "solar:info-circle-linear"} width={11} height={11} />
            {ATTENDANCE_SOURCE_LABEL[record.status_source]?.th ?? record.status_source}
          </span>
        )}
      </span>
    </div>
  );
}

// ─── page ─────────────────────────────────────────────────────────────────────

export default function StudentCourseDetailPage() {
  const params = useParams<{ courseId: string }>();
  const searchParams = useSearchParams();
  const router = useRouter();
  const t = useI18n();
  const { language } = useGlobalSettings();

  const requestedTab = searchParams.get("tab");
  const initialTabKey: TabKey = (requestedTab && TAB_MAP[requestedTab]) ? TAB_MAP[requestedTab] : "Overview";
  const [activeTab, setActiveTab] = useState<TabKey>(initialTabKey);
  const [selectedScoreCategory, setSelectedScoreCategory] = useState<ScoreCategoryKey>("all");
  const [scoreStatusFilter, setScoreStatusFilter] = useState<ScoreStatusFilter>("all");
  // เปิดรายละเอียดได้ทีละงาน หน้าจะไม่ยาวขึ้นเรื่อย ๆ เมื่อรายวิชามีงานเยอะ
  const [openAssignmentId, setOpenAssignmentId] = useState<number | null>(null);
  const [data, setData] = useState<MyStudentCourseResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [notifs, setNotifs] = useState<UserNotificationItem[]>([]);
  const [examSeats, setExamSeats] = useState<MyExamSeat[]>([]);
  const [isExamSeatsLoading, setIsExamSeatsLoading] = useState(false);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [expandedBonusDays, setExpandedBonusDays] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let active = true;
    const load = async () => {
      if (!params.courseId) return;
      setIsLoading(true);
      setErrorMessage(null);
      try {
        const [courseRes, notifRes] = await Promise.all([
          studentService.getMyCourse(params.courseId),
          userNotificationService.getNotifications(20, 0, params.courseId),
        ]);
        if (!active) return;
        if (!courseRes.success || !courseRes.data) {
          setErrorMessage(courseRes.message || "ไม่พบข้อมูลรายวิชา");
          setData(null);
          return;
        }
        setData(courseRes.data);
        setNotifs(notifRes.items);
      } catch (error) {
        if (!active) return;
        setErrorMessage(error instanceof Error ? error.message : "โหลดข้อมูลรายวิชาไม่สำเร็จ");
      } finally {
        if (active) setIsLoading(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [params.courseId]);

  useEffect(() => {
    const key = requestedTab && TAB_MAP[requestedTab] ? TAB_MAP[requestedTab] : "Overview";
    setActiveTab(key);
  }, [requestedTab]);

  useEffect(() => {
    if (activeTab !== "ExamSeats" || !params.courseId) return;
    let active = true;
    const loadSeats = async () => {
      setIsExamSeatsLoading(true);
      try {
        const seats = await getMyExamSeats(params.courseId);
        if (active) setExamSeats(seats);
      } catch {
        // silently ignore — seats may not be configured yet
      } finally {
        if (active) setIsExamSeatsLoading(false);
      }
    };
    void loadSeats();
    return () => { active = false; };
  }, [activeTab, params.courseId]);

  useEffect(() => {
    setExpandedBonusDays({});
    setSelectedScoreCategory("all");
    setScoreStatusFilter("all");
    setOpenAssignmentId(null);
  }, [params.courseId]);

  // The instructor's "who has viewed" count means the student actually saw
  // the score on this page, so it is recorded only when the Scores tab is
  // open and there is at least one published exam score to see.
  const publishedExamCount = data?.course.examScores.length ?? 0;
  useEffect(() => {
    if (activeTab !== "Scores" || !params.courseId || publishedExamCount === 0) return;
    void studentService.recordExamScoreViews(params.courseId).catch(() => {
      // best effort: a failed view record must never break the scores page
    });
  }, [activeTab, params.courseId, publishedExamCount]);

  const bonusRecords = useMemo(() => data?.course.bonusScore?.records ?? [], [data]);
  const bonusGroups = useMemo(() => {
    const grouped = new Map<string, { label: string; total: number; records: typeof bonusRecords }>();

    bonusRecords.forEach((record) => {
      const key = bonusDateKey(record.given_at);
      const existing = grouped.get(key);
      if (existing) {
        existing.total += record.score;
        existing.records.push(record);
        return;
      }
      grouped.set(key, {
        label: fmt(record.given_at, { day: "numeric", month: "long", year: "numeric" }),
        total: record.score,
        records: [record],
      });
    });

    return Array.from(grouped.entries())
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([key, value]) => ({
        key,
        label: value.label,
        total: value.total,
        records: value.records.sort((a, b) => new Date(b.given_at).getTime() - new Date(a.given_at).getTime()),
      }));
  }, [bonusRecords]);

  // ── loading ──
  if (isLoading) {
    return (
      <div className="flex flex-col gap-4">
        <div className="cg-cover animate-pulse" style={{ background: "var(--cg-fill-strong)" }} />
        <div className="cg-list">
          {[0, 1, 2].map((i) => (
            <div key={i} className="cg-row animate-pulse">
              <div className="h-9 w-9 shrink-0 rounded-xl" style={{ background: "var(--cg-fill-strong)" }} />
              <div className="flex-1 space-y-2">
                <div className="h-3.5 w-2/3 rounded-full" style={{ background: "var(--cg-fill-strong)" }} />
                <div className="h-2.5 w-1/2 rounded-full" style={{ background: "var(--cg-fill)" }} />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // ── error ──
  if (errorMessage || !data) {
    return (
      <div className="flex flex-col gap-4" style={{ paddingTop: "calc(var(--app-safe-top) + 24px)" }}>
        <div className="cg-list">
          <div className="cg-row items-start">
            <span className="cg-row-ico mt-0.5" style={{ background: "var(--cg-danger-soft)", color: "var(--cg-danger)" }}>
              <Icon icon="solar:danger-triangle-linear" width={17} height={17} />
            </span>
            <span className="cg-row-body">
              <span className="cg-row-title">ไม่สามารถเปิดรายวิชาได้</span>
              <span className="cg-row-sub">{errorMessage ?? "ไม่พบข้อมูลรายวิชา"}</span>
            </span>
          </div>
        </div>
        <Link href="/student/courses" className="cg-btn text-center">กลับไปหน้ารายวิชา</Link>
      </div>
    );
  }

  const course = data.course;
  const summary = course.attendance.summary;
  const totalAttend = summary.present + summary.late + summary.leave + summary.absent;
  const attendPct = totalAttend > 0 ? Math.round((summary.present / totalAttend) * 100) : 0;

  const visibleAssignments = course.assignments.filter((a) => !shouldHideGroupAssignment(a));
  const visibleTotalScore = visibleAssignments.reduce((sum, a) => sum + (a.score ?? 0), 0);
  const visibleTotalMaxScore = visibleAssignments.reduce((sum, a) => sum + a.max_score, 0);
  const visibleWaitingMax = visibleAssignments.reduce((sum, a) => sum + assignmentWaitingMax(a), 0);
  const totalTone = scoreTone(Math.round(percentOf(visibleTotalScore, visibleTotalMaxScore - visibleWaitingMax)));
  const gradedAssignmentCount = visibleAssignments.filter((a) => assignmentProgress(a) === "graded").length;

  const statusChips: Array<{ key: ScoreStatusFilter; label: string; count: number; color: string }> = [
    { key: "graded", label: "ตรวจครบแล้ว", count: gradedAssignmentCount, color: "var(--cg-success)" },
    { key: "waiting", label: "รอตรวจหรือไม่ครบ", count: visibleAssignments.length - gradedAssignmentCount, color: "var(--cg-warning)" },
    { key: "all", label: "งานทั้งหมด", count: visibleAssignments.length, color: "var(--cg-text)" },
  ];

  // ตัวกรองสถานะใช้กับรายการงานเท่านั้น จำนวนบนปุ่มและคะแนนรวมยังนับจากงานทั้งหมดเสมอ
  const groupByType = (list: AssignmentScore[]) => ({
    lab: list.filter((a) => a.type !== "assignment" && a.type !== "quiz" && a.type !== "permanent_group" && a.type !== "weekly_group"),
    homework: list.filter((a) => a.type === "assignment"),
    quiz: list.filter((a) => a.type === "quiz"),
    group: list.filter((a) => a.type === "permanent_group"),
    weekly: list.filter((a) => a.type === "weekly_group"),
  });
  // จำนวนในปุ่มหมวดนับจากงานทั้งหมด ส่วนรายการที่แสดงผ่านตัวกรองสถานะด้วย
  const scoreGroups = groupByType(visibleAssignments);
  const filteredScoreGroups = groupByType(visibleAssignments.filter((a) => matchesStatusFilter(a, scoreStatusFilter)));

  const scoreCategoryOptions = ([
    { key: "all", label: "ทั้งหมด" },
    { key: "lab", label: "งานในคาบ", count: scoreGroups.lab.length },
    { key: "homework", label: "การบ้าน", count: scoreGroups.homework.length },
    { key: "quiz", label: "Quiz", count: scoreGroups.quiz.length },
    { key: "group", label: "งานกลุ่ม", count: scoreGroups.group.length },
    { key: "weekly", label: "งานสัปดาห์", count: scoreGroups.weekly.length },
    { key: "exams", label: "คะแนนสอบ", count: course.examScores.length },
    { key: "bonus", label: "คะแนนพิเศษ", count: bonusGroups.length },
  ] as Array<{ key: ScoreCategoryKey; label: string; count?: number }>)
    .filter((o) => o.key === "all" || (o.count ?? 0) > 0);

  const scoreSections = ([
    { key: "lab" as const, label: "งานในคาบ", items: filteredScoreGroups.lab },
    { key: "homework" as const, label: "การบ้าน", items: filteredScoreGroups.homework },
    { key: "quiz" as const, label: "Quiz", items: filteredScoreGroups.quiz },
    { key: "group" as const, label: "งานกลุ่ม", items: filteredScoreGroups.group },
    { key: "weekly" as const, label: "งานสัปดาห์", items: filteredScoreGroups.weekly },
  ]).filter((s) => s.items.length > 0 && (selectedScoreCategory === "all" || selectedScoreCategory === s.key));
  // ตัวกรองสถานะเป็นเรื่องของงานที่รอตรวจ คะแนนสอบและคะแนนพิเศษจึงแสดงเฉพาะตอนดูทุกสถานะ
  const showExamScores = course.examScores.length > 0 && scoreStatusFilter === "all" && (selectedScoreCategory === "all" || selectedScoreCategory === "exams");
  const showBonusScores = bonusGroups.length > 0 && scoreStatusFilter === "all" && (selectedScoreCategory === "all" || selectedScoreCategory === "bonus");

  const summaryCells = [
    { label: "มาเรียน", val: summary.present, icon: "solar:check-circle-linear", bg: "var(--cg-success-soft)", fg: "var(--cg-success)" },
    { label: "สาย", val: summary.late, icon: "solar:clock-circle-linear", bg: "var(--cg-warning-soft)", fg: "var(--cg-warning)" },
    { label: "ลา", val: summary.leave, icon: "solar:letter-linear", bg: "var(--cg-info-soft)", fg: "var(--cg-info)" },
    { label: "ขาด", val: summary.absent, icon: "solar:close-circle-linear", bg: "var(--cg-danger-soft)", fg: "var(--cg-danger)" },
  ];

  const tabLabels: Record<TabKey, string> = {
    Overview: "ภาพรวม",
    Scores: "คะแนน",
    Attendance: "เช็กชื่อ",
    Leave: "การลา",
    ExamSeats: t("examSeats"),
    Updates: "อัปเดต",
  };

  const sectionText = course.course.sections
    .map((s) => s.section_no || s.name || String(s.id))
    .filter(Boolean)
    .join(", ");

  const formatExamSeatType = (seat: MyExamSeat) => {
    const examTypeLabel = seat.exam_type === "midterm" ? t("midtermExam") : t("finalExam");
    const componentLabel = seat.component === "lab" ? t("practicalComponent") : t("lectureComponent");
    return `${examTypeLabel} (${componentLabel})`;
  };

  return (
    <div className="flex flex-col gap-4">
      {/* ── cover ──────────────────────────────────────────────────── */}
      <div className="cg-cover">
        {course.course.image ? (
          <CourseCoverImage
            src={course.course.image}
            alt={course.course.name}
            positionX={course.course.cover_position_x}
            positionY={course.course.cover_position_y}
            zoom={course.course.cover_zoom}
            className="absolute inset-0"
            priority
          />
        ) : (
          <span className="absolute inset-0" style={{ background: courseCoverFallback(course.course.code) }} />
        )}
        <span className="cg-cover-scrim" />

        <button type="button" className="cg-cover-btn left-4" onClick={() => router.back()}>
          <Icon icon="solar:alt-arrow-left-linear" width={17} height={17} />
          ย้อนกลับ
        </button>
        <span className="cg-cover-btn right-4" style={{ cursor: "default" }}>
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: course.course.is_active ? "#4ade80" : "#94a3b8" }} />
          {course.course.is_active ? "กำลังเรียน" : "ปิดแล้ว"}
        </span>

        <div className="cg-cover-text">
          <span className="cg-cover-code">{course.course.code}</span>
          <h1 className="cg-cover-name">{course.course.name}</h1>
        </div>
      </div>

      {/* ── meta ───────────────────────────────────────────────────── */}
      <div className="flex flex-wrap gap-[7px]">
        <span className="cg-meta-chip">
          <Icon icon="solar:calendar-linear" width={13} height={13} style={{ color: "var(--cg-text-3)" }} />
          เทอม <b className="font-medium" style={{ color: "var(--cg-text)" }}>{course.course.semester}/{course.course.year}</b>
        </span>
        {sectionText && (
          <span className="cg-meta-chip">
            <Icon icon="solar:bookmark-linear" width={13} height={13} style={{ color: "var(--cg-text-3)" }} />
            กลุ่มเรียนที่ <b className="font-medium" style={{ color: "var(--cg-text)" }}>{sectionText}</b>
          </span>
        )}
        <span className="cg-meta-chip">
          <Icon icon="solar:user-linear" width={13} height={13} style={{ color: "var(--cg-text-3)" }} />
          {data.student.full_name}
        </span>
      </div>

      {/* ── tabs ───────────────────────────────────────────────────── */}
      <div className="cg-pill-row">
        {tabKeys.map((key) => (
          <button key={key} type="button" className="cg-pill" data-active={activeTab === key} onClick={() => setActiveTab(key)}>
            {tabLabels[key]}
          </button>
        ))}
      </div>

      {/* ── overview ───────────────────────────────────────────────── */}
      {activeTab === "Overview" && (
        <div className="flex flex-col gap-[18px]">
          <section className="flex flex-col gap-2">
            <p className="cg-section-label">กลุ่มของฉัน</p>
            <div className="cg-list">
              {course.course.my_groups && course.course.my_groups.length > 0 ? (
                course.course.my_groups.map((group) => {
                  const open = openGroups[group.id] ?? false;
                  return (
                    <div key={group.id}>
                      <button
                        type="button"
                        className="cg-row"
                        onClick={() => setOpenGroups((prev) => ({ ...prev, [group.id]: !prev[group.id] }))}
                      >
                        <span className="cg-row-ico" style={{ background: "var(--cg-violet-soft)", color: "var(--cg-violet)" }}>
                          <Icon icon="solar:users-group-rounded-linear" width={17} height={17} />
                        </span>
                        <span className="cg-row-body">
                          <span className="cg-row-title">{group.name}</span>
                          <span className="cg-row-sub">{studentGroupTypeLabel(group)} สมาชิก {group.members.length} คน</span>
                        </span>
                        <Icon
                          icon="solar:alt-arrow-down-linear"
                          className="cg-chevron"
                          width={15}
                          height={15}
                          style={{ transform: open ? "rotate(180deg)" : undefined, transition: "transform .18s" }}
                        />
                      </button>
                      {open && (
                        <div className="flex flex-col gap-1.5 px-3.5 pb-3.5 pl-[62px]">
                          {group.members.length > 0 ? group.members.map((member) => (
                            <div key={member.id} className="flex items-center justify-between gap-2 rounded-[10px] px-2.5 py-1.5" style={{ background: "var(--cg-fill)" }}>
                              <span className="truncate text-[11.5px] font-light">{member.full_name}</span>
                              <span className="cg-mono shrink-0 text-[10.5px]" style={{ color: "var(--cg-text-3)" }}>{member.student_id}</span>
                            </div>
                          )) : (
                            <p className="text-[11.5px] font-light" style={{ color: "var(--cg-text-3)" }}>ยังไม่มีสมาชิกในกลุ่ม</p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="cg-empty">
                  <Icon icon="solar:users-group-rounded-linear" width={27} height={27} />
                  <span className="text-[11.5px] font-light">ยังไม่ถูกจัดกลุ่มในรายวิชานี้</span>
                </div>
              )}
            </div>
          </section>

          <section className="flex flex-col gap-2">
            <p className="cg-section-label">สรุปการเข้าเรียน</p>
            <div className="cg-stat4">
              {summaryCells.map((s) => (
                <div key={s.label} style={{ background: s.bg, color: s.fg }}>
                  <Icon icon={s.icon} width={16} height={16} />
                  <b className="cg-mono text-base font-semibold leading-tight">{s.val}</b>
                  <span className="text-[10px] font-normal" style={{ color: "var(--cg-text-2)" }}>{s.label}</span>
                </div>
              ))}
            </div>
            <div className="cg-progress mt-0.5"><i style={{ width: `${attendPct}%`, background: "var(--cg-success)" }} /></div>
            <p className="text-right text-[11px] font-light" style={{ color: "var(--cg-text-3)" }}>เข้าเรียน {attendPct}%</p>
          </section>

          <section className="flex flex-col gap-2">
            <p className="cg-section-label">สรุปคะแนน</p>
            <div className="cg-list">
              <div className="cg-row items-start">
                <span className="cg-row-ico mt-0.5" style={{ background: "var(--cg-info-soft)", color: "var(--cg-info)" }}>
                  <Icon icon="solar:medal-ribbon-linear" width={17} height={17} />
                </span>
                <span className="cg-row-body">
                  <span className="cg-row-title">คะแนนรวมจากงานทั้งหมด</span>
                  <ScoreBar score={visibleTotalScore} max={visibleTotalMaxScore} />
                </span>
              </div>
              {course.bonusScore && course.bonusScore.total > 0 && (
                <div className="cg-row">
                  <span className="cg-row-ico" style={{ background: "var(--cg-warning-soft)", color: "var(--cg-warning)" }}>
                    <Icon icon="solar:star-linear" width={17} height={17} />
                  </span>
                  <span className="cg-row-body"><span className="cg-row-title">คะแนนพิเศษสะสม</span></span>
                  <span className="cg-mono text-sm font-semibold" style={{ color: "var(--cg-warning)" }}>+{course.bonusScore.total}</span>
                </div>
              )}
            </div>
          </section>

          <section className="flex flex-col gap-2">
            <p className="cg-section-label">ประกาศจากรายวิชา</p>
            <div className="cg-list">
              {notifs.length > 0 ? notifs.slice(0, 3).map((n) => {
                const style = notifStyleFor(n.type);
                return (
                  <div key={n.id} className="cg-row items-start">
                    <span className="cg-row-ico mt-0.5" style={{ background: style.bg, color: style.fg }}>
                      <Icon icon={style.icon} width={17} height={17} />
                    </span>
                    <span className="cg-row-body">
                      <span className="cg-row-title">{getNotificationHeadline(n, language, t)}</span>
                      <span className="cg-row-sub line-clamp-2">{getNotificationMessage(n, language, t)}</span>
                    </span>
                  </div>
                );
              }) : (
                <div className="cg-empty">
                  <Icon icon="solar:bell-off-linear" width={27} height={27} />
                  <span className="text-[11.5px] font-light">ยังไม่มีประกาศจากรายวิชานี้</span>
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* ── scores ─────────────────────────────────────────────────── */}
      {activeTab === "Scores" && (
        <div className="flex flex-col gap-4">
          <div className="cg-card flex flex-col gap-3">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[12.5px] font-normal" style={{ color: "var(--cg-text-2)" }}>คะแนนรวมจากงานทั้งหมด</span>
              <span className="cg-mono text-xl font-semibold">
                {displayScore(visibleTotalScore)}
                <small className="text-[12.5px] font-normal" style={{ color: "var(--cg-text-2)" }}> / {displayScore(visibleTotalMaxScore)}</small>
              </span>
            </div>
            <SplitScoreBar earned={visibleTotalScore} waiting={visibleWaitingMax} max={visibleTotalMaxScore} tone={totalTone} />
            {visibleAssignments.length > 0 && (
              <div className="grid grid-cols-3 gap-2">
                {statusChips.map((chip) => {
                  const active = scoreStatusFilter === chip.key;
                  return (
                    <button
                      key={chip.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setScoreStatusFilter(active && chip.key !== "all" ? "all" : chip.key)}
                      className="flex min-h-14 flex-col items-start justify-center gap-0.5 rounded-xl px-2.5 py-2 text-left"
                      style={{
                        background: active ? "var(--cg-fill-strong)" : "var(--cg-fill)",
                        border: `1px solid ${active ? "var(--cg-accent)" : "transparent"}`,
                      }}
                    >
                      <span className="cg-mono text-lg font-semibold leading-tight" style={{ color: chip.color }}>{chip.count}</span>
                      <span className="text-xs leading-snug" style={{ color: "var(--cg-text-2)" }}>{chip.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="cg-pill-row">
            {scoreCategoryOptions.map((o) => (
              <button key={o.key} type="button" className="cg-pill" data-active={selectedScoreCategory === o.key} onClick={() => setSelectedScoreCategory(o.key)}>
                {o.label}{o.count != null ? ` (${o.count})` : ""}
              </button>
            ))}
          </div>

          {scoreSections.map((section) => (
            <section key={section.key} className="flex flex-col gap-2">
              <p className="cg-section-label">
                {section.label} <span className="font-normal" style={{ color: "var(--cg-text-3)" }}>{section.items.length} งาน</span>
              </p>
              <div className="cg-list">
                {section.items.map((a) => (
                  <AssignmentRow
                    key={a.id}
                    a={a}
                    expanded={openAssignmentId === a.id}
                    onToggle={() => setOpenAssignmentId((current) => (current === a.id ? null : a.id))}
                  />
                ))}
              </div>
            </section>
          ))}

          {showExamScores && (
            <section className="flex flex-col gap-2">
              <p className="cg-section-label">คะแนนสอบ</p>
              <div className="cg-list">
                {course.examScores.map((e) => <ExamRow key={e.id} e={e} />)}
              </div>
            </section>
          )}

          {showBonusScores && (
            <section className="flex flex-col gap-2">
              <p className="cg-section-label">คะแนนพิเศษ รวม +{course.bonusScore.total}</p>
              <div className="cg-list">
                {bonusGroups.map((group) => {
                  const isExpanded = expandedBonusDays[group.key] ?? false;
                  const shown = isExpanded ? group.records : group.records.slice(0, 1);
                  return (
                    <div key={group.key}>
                      <button
                        type="button"
                        className="cg-row"
                        onClick={() => setExpandedBonusDays((prev) => ({ ...prev, [group.key]: !prev[group.key] }))}
                      >
                        <span className="cg-row-ico" style={{ background: "var(--cg-warning-soft)", color: "var(--cg-warning)" }}>
                          <Icon icon="solar:star-linear" width={17} height={17} />
                        </span>
                        <span className="cg-row-body">
                          <span className="cg-row-title">{group.label}</span>
                          <span className="cg-row-sub">{group.records.length} รายการในวันนี้</span>
                        </span>
                        <span className="cg-mono text-sm font-semibold" style={{ color: "var(--cg-warning)" }}>+{group.total}</span>
                      </button>
                      <div className="flex flex-col gap-1.5 px-3.5 pb-3.5 pl-[62px]">
                        {shown.map((b, i) => (
                          <div key={`${group.key}-${i}`} className="flex items-start justify-between gap-3 rounded-[10px] px-2.5 py-2" style={{ background: "var(--cg-fill)" }}>
                            <span className="min-w-0 flex-1">
                              <span className="block text-[11.5px] font-medium">{b.reason}</span>
                              {b.given_by && (
                                <span className="block text-[10.5px] font-light" style={{ color: "var(--cg-text-3)" }}>
                                  โดย {b.given_by} เมื่อ {fmt(b.given_at)}
                                </span>
                              )}
                            </span>
                            <span className="cg-mono shrink-0 text-[11.5px] font-medium" style={{ color: "var(--cg-warning)" }}>+{b.score}</span>
                          </div>
                        ))}
                        {!isExpanded && group.records.length > 1 && (
                          <p className="text-[10.5px] font-light" style={{ color: "var(--cg-text-3)" }}>
                            และอีก {group.records.length - 1} รายการ
                          </p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {scoreSections.length === 0 && !showExamScores && !showBonusScores && (
            <div className="cg-list">
              <div className="cg-empty">
                <Icon icon="solar:medal-ribbon-linear" width={27} height={27} />
                <span className="text-xs">
                  {scoreStatusFilter === "graded"
                    ? "ยังไม่มีงานที่ตรวจครบในหมวดนี้"
                    : scoreStatusFilter === "waiting"
                      ? "ไม่มีงานที่รอตรวจในหมวดนี้"
                      : "ยังไม่มีคะแนนที่แสดงได้"}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── attendance ─────────────────────────────────────────────── */}
      {activeTab === "Attendance" && (
        <div className="flex flex-col gap-4">
          <div className="cg-stat4">
            {summaryCells.map((s) => (
              <div key={s.label} style={{ background: s.bg, color: s.fg }}>
                <Icon icon={s.icon} width={16} height={16} />
                <b className="cg-mono text-base font-semibold leading-tight">{s.val}</b>
                <span className="text-[10px] font-normal" style={{ color: "var(--cg-text-2)" }}>{s.label}</span>
              </div>
            ))}
          </div>

          <div className="cg-list">
            {course.attendance.records.length > 0 ? (
              course.attendance.records.map((r) => <AttendanceRow key={r.id} record={r} />)
            ) : (
              <div className="cg-empty">
                <Icon icon="solar:calendar-linear" width={27} height={27} />
                <span className="text-[11.5px] font-light">ยังไม่มีบันทึกการเช็กชื่อ</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── leave ──────────────────────────────────────────────────── */}
      {activeTab === "Leave" && params.courseId && <LeaveTab courseId={params.courseId} />}

      {/* ── exam seats ─────────────────────────────────────────────── */}
      {activeTab === "ExamSeats" && (
        <div className="flex flex-col gap-4">
          {isExamSeatsLoading ? (
            <div className="cg-list">
              <div className="cg-row animate-pulse">
                <div className="h-9 w-9 shrink-0 rounded-xl" style={{ background: "var(--cg-fill-strong)" }} />
                <div className="h-3.5 w-1/2 rounded-full" style={{ background: "var(--cg-fill-strong)" }} />
              </div>
            </div>
          ) : examSeats.length === 0 ? (
            <div className="cg-list">
              <div className="cg-empty">
                <Icon icon="solar:armchair-linear" width={27} height={27} />
                <span className="text-[11.5px] font-light">{t("studentExamSeatEmpty")}</span>
              </div>
            </div>
          ) : (
            examSeats.map((seat) => (
              <div key={`${seat.session_id}-${seat.exam_type}-${seat.component}`} className="cg-card">
                <div className="flex items-center justify-between gap-2.5">
                  <span className="text-[12.5px] font-medium">{formatExamSeatType(seat)}</span>
                  <span className="cg-badge cg-badge-success">ยืนยันที่นั่งแล้ว</span>
                </div>
                <div className="mt-3.5 flex items-center gap-4">
                  <span className="cg-queue-num">{seat.seat_label || seat.desk_number}</span>
                  <span className="self-stretch" style={{ width: 1, background: "var(--cg-line)" }} />
                  <span className="flex flex-col gap-1.5">
                    <span className="flex items-center gap-1.5 text-[12.5px] font-medium">
                      <Icon icon="solar:buildings-linear" width={14} height={14} style={{ color: "var(--cg-text-3)" }} />
                      {seat.classroom_name}
                    </span>
                    <span className="flex items-center gap-1.5 text-[12.5px] font-light">
                      <Icon icon="solar:armchair-linear" width={14} height={14} style={{ color: "var(--cg-text-3)" }} />
                      โต๊ะที่ {seat.desk_number}
                    </span>
                  </span>
                </div>
                <div className="mt-3.5 flex gap-5 border-t pt-3.5" style={{ borderColor: "var(--cg-line)" }}>
                  <span className="flex flex-col gap-0.5">
                    <span className="text-[10.5px]" style={{ color: "var(--cg-text-3)" }}>วันสอบ</span>
                    <b className="cg-mono text-[13px] font-medium">{seat.exam_date}</b>
                  </span>
                  <span className="flex flex-col gap-0.5">
                    <span className="text-[10.5px]" style={{ color: "var(--cg-text-3)" }}>เวลา</span>
                    <b className="cg-mono text-[13px] font-medium">{seat.start_time}–{seat.end_time} น.</b>
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* ── updates ────────────────────────────────────────────────── */}
      {activeTab === "Updates" && (
        <div className="cg-list">
          {notifs.length > 0 ? notifs.map((n) => {
            const style = notifStyleFor(n.type);
            return (
              <div key={n.id} className="cg-row items-start">
                <span className="cg-row-ico mt-0.5" style={{ background: style.bg, color: style.fg }}>
                  <Icon icon={style.icon} width={17} height={17} />
                </span>
                <span className="cg-row-body">
                  <span className="cg-row-title">{getNotificationHeadline(n, language, t)}</span>
                  <span className="cg-row-sub line-clamp-2">{getNotificationMessage(n, language, t)}</span>
                  <span className="cg-row-sub" style={{ color: "var(--cg-text-3)" }}>{fmt(n.created_at)}</span>
                </span>
              </div>
            );
          }) : (
            <div className="cg-empty">
              <Icon icon="solar:bell-off-linear" width={27} height={27} />
              <span className="text-[11.5px] font-light">ยังไม่มีการแจ้งเตือนจากรายวิชานี้</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
