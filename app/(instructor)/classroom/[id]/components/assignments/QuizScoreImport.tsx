import { useMemo, useState } from "react";
import { Button } from "@heroui/button";
import { Textarea } from "@heroui/input";
import { Select, SelectItem } from "@heroui/select";
import { addToast } from "@heroui/toast";
import { formatScoreValue } from "@/lib/score-input";
import { MAX_QUIZ_PASTE_ROWS, previewQuizScores } from "@/lib/quiz-score-paste";
import scoreService, { type ScoresData } from "@/services/score.service";

interface QuizScoreImportProps {
    data: ScoresData;
    isEnglish: boolean;
    isSubmitting: boolean;
    setIsSubmitting: (value: boolean) => void;
    onRefresh: () => Promise<void>;
    onSaved: () => void;
}

export function QuizScoreImport({ data, isEnglish, isSubmitting, setIsSubmitting, onRefresh, onSaved }: QuizScoreImportProps) {
    const [text, setText] = useState("");
    const [itemId, setItemId] = useState<number>();
    const [failure, setFailure] = useState("");
    const t = (th: string, en: string) => isEnglish ? en : th;
    const { assignment, student_scores: roster } = data;
    const subItems = assignment.subItems ?? [];
    const item = subItems.find(({ id }) => id === itemId);
    const maxScore = Number(item?.max_score ?? assignment.max_score);
    const hasTarget = subItems.length === 0 || item !== undefined;
    const { rows, tooManyRows } = useMemo(
        () => previewQuizScores(text, roster, maxScore, item?.id),
        [text, roster, maxScore, item?.id],
    );
    const invalidCount = rows.filter((row) => row.error !== null).length;
    const rowErrors = {
        columns: t("ต้องมีรหัสนักศึกษาและคะแนน 2 คอลัมน์", "Use two columns: student ID and score"),
        duplicate: t("รหัสนักศึกษาซ้ำ", "Duplicate student ID"),
        student: t("ไม่พบรหัสในรายวิชา", "Student ID not found in this course"),
        score: t("ใส่คะแนนเป็นตัวเลข ทศนิยมไม่เกิน 2 ตำแหน่ง", "Enter a number with up to 2 decimal places"),
        range: t(`คะแนนต้องอยู่ระหว่าง 0 ถึง ${maxScore}`, `Score must be between 0 and ${maxScore}`),
        attendance: t("ไม่ผ่านเงื่อนไขการเข้าเรียน", "Attendance requirement not met"),
        graded: t("มีคะแนนแล้ว ใช้เมนูแก้ไขคะแนน", "Already graded. Use Edit score."),
    };

    async function save() {
        if (!hasTarget || !rows.length || invalidCount || isSubmitting) return;
        const scores = rows.flatMap((row) =>
            row.student && row.score !== null ? [{ student_id: row.student.id, score: row.score }] : [],
        );
        setIsSubmitting(true);
        setFailure("");
        try {
            await scoreService.importQuizScores({
                assignment_id: assignment.id,
                sub_item_id: item?.id,
                scores,
            });
            setText("");
            addToast({
                color: "success",
                title: t("บันทึกคะแนน Quiz แล้ว", "Quiz scores saved"),
                description: t(`บันทึกคะแนนสำหรับนักศึกษา ${scores.length} คน`, `Saved scores for ${scores.length} student(s).`),
            });
            onSaved();
        } catch (error) {
            setFailure(error instanceof Error ? error.message : t("บันทึกคะแนนไม่สำเร็จ", "Could not save scores."));
        } finally {
            try {
                await onRefresh();
            } finally {
                setIsSubmitting(false);
            }
        }
    }

    return (
        <div className="space-y-4">
            {subItems.length > 0 && (
                <Select
                    label={t("ข้อที่ต้องการลงคะแนน", "Quiz item")}
                    variant="bordered"
                    selectedKeys={item ? [String(item.id)] : []}
                    onSelectionChange={(keys) => {
                        setItemId(keys === "all" ? undefined : Number([...keys][0]) || undefined);
                        setFailure("");
                    }}
                    isDisabled={isSubmitting}
                >
                    {subItems.map((subItem) => (
                        <SelectItem key={String(subItem.id)} textValue={subItem.name}>
                            {subItem.name} / {formatScoreValue(Number(subItem.max_score))}
                        </SelectItem>
                    ))}
                </Select>
            )}
            <Textarea
                label={t("วางคะแนนจาก Excel", "Paste scores from Excel")}
                labelPlacement="outside"
                description={t(
                    "คัดลอก 2 คอลัมน์ตามลำดับ รหัสนักศึกษา และคะแนน สามารถวางพร้อมหัวคอลัมน์ได้",
                    "Copy two columns in this order: student ID and score. Column headers are optional.",
                )}
                placeholder={t("รหัสนักศึกษา    คะแนน", "Student ID    Score")}
                variant="bordered"
                classNames={{
                    input: "tabular-nums [tab-size:8]",
                    description: "text-default-600",
                }}
                value={text}
                onValueChange={(value) => { setText(value); setFailure(""); }}
                spellCheck="false"
                minRows={4}
                maxRows={7}
                isDisabled={!hasTarget || isSubmitting}
            />

            {tooManyRows && (
                <p role="alert" className="text-sm text-danger">
                    {t(`วางได้ครั้งละไม่เกิน ${MAX_QUIZ_PASTE_ROWS} แถว`, `Paste up to ${MAX_QUIZ_PASTE_ROWS} rows at a time.`)}
                </p>
            )}
            {hasTarget && rows.length > 0 && (
                <div className="space-y-2">
                    <p aria-live="polite" className={`text-sm font-medium ${invalidCount ? "text-danger" : "text-foreground"}`}>
                        {invalidCount
                            ? t(`แก้ไข ${invalidCount} จาก ${rows.length} แถวก่อนบันทึก`, `Fix ${invalidCount} of ${rows.length} rows to continue.`)
                            : t(`พร้อมบันทึก ${rows.length} รายการ · คะแนนเต็ม ${maxScore}`, `${rows.length} ready to save · Maximum score ${maxScore}`)}
                    </p>
                    <div
                        role="region"
                        aria-label={t("ตัวอย่างคะแนนก่อนบันทึก", "Score preview")}
                        tabIndex={0}
                        className="max-h-64 overflow-auto rounded-lg border border-default-200 focus-visible:outline-2 focus-visible:outline-primary"
                    >
                        <table className="w-full text-left text-sm">
                            <thead className="sticky top-0 bg-content2 text-default-700">
                                <tr>
                                    <th scope="col" className="px-2 py-2">{t("แถว", "Row")}</th>
                                    <th scope="col" className="px-2 py-2">{t("นักศึกษา", "Student")}</th>
                                    <th scope="col" className="px-2 py-2">{t("คะแนน", "Score")}</th>
                                    <th scope="col" className="px-2 py-2">{t("สถานะ", "Status")}</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-default-200">
                                {rows.map((row) => (
                                    <tr key={row.line} className="bg-content1 align-top">
                                        <td className="px-2 py-2 tabular-nums">{row.line}</td>
                                        <td className="max-w-36 px-2 py-2">
                                            {row.student && <span className="block break-words">{row.student.full_name}</span>}
                                            <span className="break-all text-default-600 tabular-nums">{row.code.slice(0, 40) || "–"}</span>
                                        </td>
                                        <td className="max-w-20 break-all px-2 py-2 tabular-nums">{row.rawScore.slice(0, 20) || "–"}</td>
                                        <td className={`px-2 py-2 ${row.error ? "text-danger" : "text-default-600"}`}>
                                            {row.error ? rowErrors[row.error] : t("พร้อมบันทึก", "Ready")}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
            {failure && <p role="alert" className="text-sm text-danger">{failure}</p>}
            <div className="flex justify-end">
                <Button
                    color="primary"
                    isDisabled={!hasTarget || !rows.length || invalidCount > 0 || isSubmitting}
                    isLoading={isSubmitting}
                    onPress={save}
                >
                    {t("บันทึกคะแนน Quiz", "Save Quiz scores")}
                </Button>
            </div>
        </div>
    );
}
