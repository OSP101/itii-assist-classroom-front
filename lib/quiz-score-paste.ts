import { SCORE_INPUT_PATTERN } from "./score-input";
import type { StudentScore } from "../services/score.service";

export const MAX_QUIZ_PASTE_ROWS = 2000;

type RowError = "columns" | "duplicate" | "student" | "score" | "range" | "attendance" | "graded";

const studentHeaders = new Set(["รหัสนักศึกษา", "studentid", "studentcode"]);
const scoreHeaders = new Set(["คะแนน", "คะแนนที่ได้", "score", "points"]);
const scorePattern = new RegExp(SCORE_INPUT_PATTERN);

export function previewQuizScores(text: string, roster: StudentScore[], maxScore: number, subItemId?: number) {
    const cells = text.split(/\r\n|\n|\r/).flatMap((line, index) => {
        if (!line.trim()) return [];
        return [{ line: index + 1, values: line.split("\t").map((cell) => cell.trim()) }];
    });

    const header = cells[0]?.values.map((cell) => cell.toLowerCase().replace(/[\s_-]/g, ""));
    if (header?.length === 2 && studentHeaders.has(header[0]) && scoreHeaders.has(header[1])) {
        cells.shift();
    }
    if (cells.length > MAX_QUIZ_PASTE_ROWS) return { rows: [], tooManyRows: true };

    const byCode = new Map(roster.map((entry) => [entry.student.student_id.trim(), entry]));
    const occurrences = new Map<string, number>();
    for (const { values: [code] } of cells) {
        occurrences.set(code, (occurrences.get(code) ?? 0) + 1);
    }

    const rows = cells.map(({ line, values }) => {
        const [code, rawScore = ""] = values;
        const entry = byCode.get(code);
        const normalizedScore = rawScore.replace(",", ".");
        const score = normalizedScore && normalizedScore !== "." && scorePattern.test(normalizedScore)
            ? Number(normalizedScore)
            : null;
        const existingScore = subItemId === undefined
            ? entry?.score
            : entry?.sub_item_scores?.find((item) => item.sub_item_id === subItemId)?.score;
        let error: RowError | null = null;
        if (values.length !== 2 || !code) error = "columns";
        else if ((occurrences.get(code) ?? 0) > 1) error = "duplicate";
        else if (!entry) error = "student";
        else if (score === null || !Number.isFinite(score)) error = "score";
        else if (score > maxScore) error = "range";
        else if (entry.can_score === false) error = "attendance";
        else if (existingScore != null) error = "graded";

        return { line, code, rawScore, score, student: entry?.student, error };
    });

    return { rows, tooManyRows: false };
}
