from __future__ import annotations

import os
import re
import sqlite3
import sys
from contextlib import contextmanager
from pathlib import Path

from PySide6.QtCore import Qt
from PySide6.QtGui import QFont
from PySide6.QtWidgets import (
    QApplication, QComboBox, QDialog, QDialogButtonBox, QFormLayout,
    QHBoxLayout, QHeaderView, QLabel, QLineEdit, QMainWindow, QMessageBox,
    QPushButton, QTableWidget, QTableWidgetItem, QVBoxLayout, QWidget,
)

APP_NAME = "Организации"
DB_NAME = "manager.db"


def app_directory() -> Path:
    # In a PyInstaller build the database sits beside the EXE.
    # In IDE mode it sits beside main.py.
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent


def database_path() -> Path:
    override = os.environ.get("MANAGER_DB_PATH", "").strip()
    if override:
        return Path(override).expanduser()
    return app_directory() / DB_NAME


class Database:
    def __init__(self, path: Path):
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.initialize()

    def connect(self) -> sqlite3.Connection:
        # Keep transactions short. DELETE journaling is used instead of WAL
        # because this first version is intended for a Windows SMB share.
        connection = sqlite3.connect(str(self.path), timeout=30)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA busy_timeout = 30000")
        # SQLite defaults to DELETE journaling; do not enable WAL on an SMB share.
        connection.execute("PRAGMA foreign_keys = ON")
        return connection

    @contextmanager
    def connection(self):
        con = self.connect()
        try:
            yield con
            con.commit()
        except Exception:
            con.rollback()
            raise
        finally:
            con.close()

    def initialize(self) -> None:
        with self.connection() as con:
            con.execute("""
                CREATE TABLE IF NOT EXISTS organizations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    chief_name TEXT NOT NULL DEFAULT '',
                    responsible_name TEXT NOT NULL DEFAULT '',
                    email TEXT NOT NULL DEFAULT '',
                    linked_organization_id INTEGER NULL,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY(linked_organization_id)
                        REFERENCES organizations(id) ON DELETE SET NULL
                )
            """)
            con.execute(
                "CREATE INDEX IF NOT EXISTS idx_organizations_name "
                "ON organizations(name COLLATE NOCASE)"
            )

    def all_organizations(self) -> list[sqlite3.Row]:
        with self.connection() as con:
            return con.execute("""
                SELECT o.id, o.name, o.chief_name, o.responsible_name, o.email,
                       o.linked_organization_id, linked.name AS linked_name
                FROM organizations o
                LEFT JOIN organizations linked ON linked.id = o.linked_organization_id
                ORDER BY o.name COLLATE NOCASE, o.id
            """).fetchall()

    def save_organization(self, values: dict, organization_id: int | None = None) -> None:
        with self.connect() as con:
            if organization_id is None:
                con.execute("""
                    INSERT INTO organizations
                        (name, chief_name, responsible_name, email, linked_organization_id)
                    VALUES (?, ?, ?, ?, ?)
                """, (
                    values["name"], values["chief_name"], values["responsible_name"],
                    values["email"], values["linked_organization_id"],
                ))
            else:
                con.execute("""
                    UPDATE organizations
                    SET name = ?, chief_name = ?, responsible_name = ?, email = ?,
                        linked_organization_id = ?, updated_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                """, (
                    values["name"], values["chief_name"], values["responsible_name"],
                    values["email"], values["linked_organization_id"], organization_id,
                ))

    def delete_organization(self, organization_id: int) -> None:
        with self.connect() as con:
            con.execute("DELETE FROM organizations WHERE id = ?", (organization_id,))


class OrganizationDialog(QDialog):
    def __init__(self, organizations: list[sqlite3.Row], current: sqlite3.Row | None = None,
                 parent: QWidget | None = None):
        super().__init__(parent)
        self.setWindowTitle("Изменить организацию" if current else "Новая организация")
        self.setMinimumWidth(480)
        self.organizations = organizations
        self.current_id = current["id"] if current else None

        self.name_edit = QLineEdit(current["name"] if current else "")
        self.chief_edit = QLineEdit(current["chief_name"] if current else "")
        self.responsible_edit = QLineEdit(current["responsible_name"] if current else "")
        self.email_edit = QLineEdit(current["email"] if current else "")
        self.email_edit.setPlaceholderText("name@example.ru")

        self.link_combo = QComboBox()
        self.link_combo.addItem("Не закреплена", None)
        for org in organizations:
            if current and org["id"] == current["id"]:
                continue
            self.link_combo.addItem(org["name"], org["id"])
        if current and current["linked_organization_id"] is not None:
            index = self.link_combo.findData(current["linked_organization_id"])
            if index >= 0:
                self.link_combo.setCurrentIndex(index)

        form = QFormLayout()
        form.setSpacing(12)
        form.addRow("Название организации *", self.name_edit)
        form.addRow("ФИО главного врача", self.chief_edit)
        form.addRow("Ответственное лицо", self.responsible_edit)
        form.addRow("Электронная почта", self.email_edit)
        form.addRow("Закреплённая организация", self.link_combo)

        hint = QLabel("Связь с другой организацией можно оставить пустой и указать позже.")
        hint.setObjectName("mutedHint")
        hint.setWordWrap(True)

        buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Save | QDialogButtonBox.StandardButton.Cancel)
        buttons.button(QDialogButtonBox.StandardButton.Save).setText("Сохранить")
        buttons.button(QDialogButtonBox.StandardButton.Cancel).setText("Отмена")
        buttons.accepted.connect(self.validate_and_accept)
        buttons.rejected.connect(self.reject)

        layout = QVBoxLayout(self)
        layout.addLayout(form)
        layout.addWidget(hint)
        layout.addWidget(buttons)

        self.name_edit.setFocus()

    def validate_and_accept(self) -> None:
        name = self.name_edit.text().strip()
        email = self.email_edit.text().strip()
        if not name:
            QMessageBox.warning(self, "Не заполнено название", "Укажите название организации.")
            self.name_edit.setFocus()
            return
        if email and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
            QMessageBox.warning(self, "Проверьте почту", "Адрес электронной почты выглядит некорректно.")
            self.email_edit.setFocus()
            return
        self.accept()

    def values(self) -> dict:
        return {
            "name": self.name_edit.text().strip(),
            "chief_name": self.chief_edit.text().strip(),
            "responsible_name": self.responsible_edit.text().strip(),
            "email": self.email_edit.text().strip(),
            "linked_organization_id": self.link_combo.currentData(),
        }


class MainWindow(QMainWindow):
    HEADERS = ["Организация", "Главный врач", "Ответственное лицо", "Электронная почта", "Закреплена за"]

    def __init__(self, db: Database):
        super().__init__()
        self.db = db
        self.rows: list[sqlite3.Row] = []
        self.setWindowTitle("Справочник организаций")
        self.resize(1120, 680)
        self.setMinimumSize(820, 520)

        title = QLabel("Организации")
        title.setObjectName("pageTitle")
        subtitle = QLabel("Единый справочник организаций, контактов и закреплений")
        subtitle.setObjectName("mutedHint")

        self.search = QLineEdit()
        self.search.setPlaceholderText("Поиск по организации, ФИО, ответственному или почте…")
        self.search.textChanged.connect(self.render_table)

        self.add_button = QPushButton("+ Добавить организацию")
        self.add_button.setObjectName("primaryButton")
        self.add_button.clicked.connect(self.add_organization)

        top_row = QHBoxLayout()
        top_row.addWidget(self.search, 1)
        top_row.addWidget(self.add_button)

        self.table = QTableWidget(0, len(self.HEADERS))
        self.table.setHorizontalHeaderLabels(self.HEADERS)
        self.table.setSelectionBehavior(QTableWidget.SelectionBehavior.SelectRows)
        self.table.setSelectionMode(QTableWidget.SelectionMode.SingleSelection)
        self.table.setEditTriggers(QTableWidget.EditTrigger.NoEditTriggers)
        self.table.setAlternatingRowColors(True)
        self.table.verticalHeader().setVisible(False)
        self.table.verticalHeader().setDefaultSectionSize(42)
        self.table.horizontalHeader().setSectionResizeMode(0, QHeaderView.ResizeMode.Stretch)
        for col in range(1, len(self.HEADERS)):
            self.table.horizontalHeader().setSectionResizeMode(col, QHeaderView.ResizeMode.ResizeToContents)
        self.table.doubleClicked.connect(self.edit_selected)

        self.count_label = QLabel()
        self.count_label.setObjectName("mutedHint")

        self.edit_button = QPushButton("Изменить")
        self.edit_button.clicked.connect(self.edit_selected)
        self.delete_button = QPushButton("Удалить")
        self.delete_button.setObjectName("dangerButton")
        self.delete_button.clicked.connect(self.delete_selected)
        self.refresh_button = QPushButton("Обновить")
        self.refresh_button.clicked.connect(self.refresh)

        bottom = QHBoxLayout()
        bottom.addWidget(self.count_label)
        bottom.addStretch()
        bottom.addWidget(self.refresh_button)
        bottom.addWidget(self.edit_button)
        bottom.addWidget(self.delete_button)

        central = QWidget()
        layout = QVBoxLayout(central)
        layout.setContentsMargins(26, 24, 26, 22)
        layout.setSpacing(14)
        layout.addWidget(title)
        layout.addWidget(subtitle)
        layout.addLayout(top_row)
        layout.addWidget(self.table, 1)
        layout.addLayout(bottom)
        self.setCentralWidget(central)

        self.refresh()

    def refresh(self) -> None:
        try:
            self.rows = self.db.all_organizations()
            self.render_table()
        except sqlite3.Error as exc:
            QMessageBox.critical(
                self, "Ошибка базы данных",
                f"Не удалось прочитать базу данных:\n{exc}\n\n"
                "Проверьте доступность сетевой папки и права на запись."
            )

    def render_table(self) -> None:
        query = self.search.text().strip().casefold() if hasattr(self, "search") else ""
        visible = []
        for row in self.rows:
            haystack = " ".join(str(row[key] or "") for key in
                                ("name", "chief_name", "responsible_name", "email", "linked_name")).casefold()
            if query in haystack:
                visible.append(row)

        self.table.setRowCount(len(visible))
        for row_index, record in enumerate(visible):
            values = [
                record["name"], record["chief_name"], record["responsible_name"],
                record["email"], record["linked_name"] or "—",
            ]
            for col, value in enumerate(values):
                item = QTableWidgetItem(value or "—")
                item.setData(Qt.ItemDataRole.UserRole, record["id"])
                if col == 0:
                    item.setFont(QFont("Segoe UI", 10, QFont.Weight.DemiBold))
                self.table.setItem(row_index, col, item)
        self.count_label.setText(f"Организаций: {len(visible)} из {len(self.rows)}")

    def selected_id(self) -> int | None:
        row = self.table.currentRow()
        if row < 0:
            return None
        item = self.table.item(row, 0)
        return int(item.data(Qt.UserRole)) if item else None

    def selected_record(self) -> sqlite3.Row | None:
        organization_id = self.selected_id()
        return next((row for row in self.rows if row["id"] == organization_id), None)

    def add_organization(self) -> None:
        dialog = OrganizationDialog(self.rows, parent=self)
        if dialog.exec() == QDialog.DialogCode.Accepted:
            self.save(dialog.values())

    def edit_selected(self) -> None:
        record = self.selected_record()
        if not record:
            QMessageBox.information(self, "Выберите организацию", "Сначала выберите строку в таблице.")
            return
        dialog = OrganizationDialog(self.rows, record, self)
        if dialog.exec() == QDialog.Accepted:
            self.save(dialog.values(), record["id"])

    def save(self, values: dict, organization_id: int | None = None) -> None:
        try:
            self.db.save_organization(values, organization_id)
            self.refresh()
        except sqlite3.Error as exc:
            QMessageBox.critical(self, "Не удалось сохранить", f"Ошибка записи в базу:\n{exc}")

    def delete_selected(self) -> None:
        record = self.selected_record()
        if not record:
            QMessageBox.information(self, "Выберите организацию", "Сначала выберите строку в таблице.")
            return
        answer = QMessageBox.question(
            self, "Удаление организации",
            f"Удалить организацию «{record['name']}»?\n"
            "Связи других организаций с ней будут очищены.",
            QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No, QMessageBox.StandardButton.No,
        )
        if answer != QMessageBox.StandardButton.Yes:
            return
        try:
            self.db.delete_organization(record["id"])
            self.refresh()
        except sqlite3.Error as exc:
            QMessageBox.critical(self, "Не удалось удалить", f"Ошибка базы данных:\n{exc}")


def main() -> int:
    app = QApplication(sys.argv)
    app.setApplicationName(APP_NAME)
    app.setStyle("Fusion")
    app.setFont(QFont("Segoe UI", 10))
    app.setStyleSheet("""
        QMainWindow, QDialog { background: #f5f7fa; }
        QLabel#pageTitle { color: #172b4d; font-size: 25px; font-weight: 650; }
        QLabel#mutedHint { color: #718096; font-size: 12px; }
        QLineEdit, QComboBox {
            background: white; border: 1px solid #d5dce5; border-radius: 7px;
            padding: 9px 11px; min-height: 20px; color: #243247;
        }
        QLineEdit:focus, QComboBox:focus { border: 1px solid #4d83c5; }
        QPushButton {
            background: white; border: 1px solid #d5dce5; border-radius: 7px;
            padding: 9px 15px; color: #26364a; min-height: 20px;
        }
        QPushButton:hover { background: #edf2f8; }
        QPushButton#primaryButton { background: #2867a8; border-color: #2867a8; color: white; font-weight: 600; }
        QPushButton#primaryButton:hover { background: #1f568f; }
        QPushButton#dangerButton { color: #a33b3b; }
        QTableWidget {
            background: white; alternate-background-color: #f7f9fc;
            border: 1px solid #e0e5ec; border-radius: 9px; gridline-color: #edf0f4;
            selection-background-color: #dceafb; selection-color: #18395e;
        }
        QHeaderView::section {
            background: #edf2f7; color: #43536a; padding: 11px 9px;
            border: none; border-bottom: 1px solid #dce3eb; font-weight: 600;
        }
        QTableWidget::item { padding: 5px 8px; }
    """)

    db = Database(database_path())
    window = MainWindow(db)
    window.show()
    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
