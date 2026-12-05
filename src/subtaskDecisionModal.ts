import { App, Modal, Setting } from "obsidian";
import { t } from "./i18n";
import type { DecidedParentAction, PendingSubtaskDecision } from "./sync/model";

type Question = PendingSubtaskDecision & { id: string };

/** A function, not a constant, so the text follows the language when the window opens. */
const choices = (): Record<PendingSubtaskDecision["kind"], [DecidedParentAction, string][]> => ({
	complete: [
		["google", t("subtasks.complete.google")],
		["unnest", t("subtasks.modal.completeUnnest")],
		["hold", t("subtasks.complete.hold")],
	],
	delete: [
		["google", t("subtasks.delete.google")],
		["unnest", t("subtasks.modal.deleteUnnest")],
	],
});

/** Asks what to do with a parent's subtasks; each answer is applied at the next sync. */
export class SubtaskDecisionModal extends Modal {
	private answered = false;

	constructor(
		app: App,
		private questions: Question[],
		private onAnswer: (id: string, answer: DecidedParentAction) => Promise<void>,
		private onAnsweredClose: () => void,
	) {
		super(app);
	}

	onOpen() {
		this.setTitle(t("subtasks.modal.title"));
		this.contentEl.createEl("p", {
			text: t("subtasks.modal.intro"),
		});
		for (const q of this.questions) {
			const row = this.contentEl.createDiv();
			new Setting(row).setName(q.title).setDesc(q.kind === "complete" ? t("subtasks.modal.completed") : t("subtasks.modal.deleted")).setHeading();
			for (const [answer, label] of choices()[q.kind]) {
				new Setting(row).setName(label).addButton((b) => b.setButtonText(t("subtasks.modal.choose")).onClick(async () => {
					await this.onAnswer(q.id, answer);
					this.answered = true;
					row.remove();
					if (!this.contentEl.querySelector("div")) this.close();
				}));
			}
		}
	}

	onClose() {
		this.contentEl.empty();
		if (this.answered) this.onAnsweredClose();
	}
}
