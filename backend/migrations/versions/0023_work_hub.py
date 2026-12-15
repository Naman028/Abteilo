"""Work Hub: project keys and details, per-project status workflows, and richer tasks.

- `core.projects` gains its board type (scrum or kanban), a lead, who can see it (department, company, or only the
  people added to `core.project_members`), start and target dates, and its workflow's name and "any status may move
  to any other" switch. `task_counter` numbers the project's tasks (KEY-1, KEY-2, ...) and only ever grows, so a
  number is never given out twice, even after a task is deleted or moved away.
- `core.project_statuses`: each project's own statuses, in board order, each in a category (to do, in progress,
  blocked, done). Counts of open and blocked work read the category, never a status name.
- `core.project_status_moves`: the moves a workflow allows. A task's status must be one of its project's statuses
  (foreign key), so a status cannot be removed while a task is in it.
- `core.tasks` gains its number, description, type, priority, rank (order inside a priority), whether it is in the
  current sprint or the backlog, a start date and the task it starts after. The task it starts after is in the
  same project (foreign key) and is cleared when that task is deleted.
- `core.task_comments`: comments on a task.
- Deleting a project or a task in the Work Hub moves it to the recycle bin: `deleted_at` and `deleted_by` are set and
  it disappears from every view, the assistant and the graph. The application role still cannot DELETE projects or
  tasks (DATA-01), so a deleted item can always be restored by an operator. Its key stays taken.

Existing data keeps its meaning: every project gets the software workflow, whose statuses are exactly the four the
old check allowed, so every task keeps its status. Tasks are numbered in the order they were created (rows created in
the same transaction, in the order they were written). Priority
starts at Medium and the order inside a priority follows the assignee, then the creation time. No lead or dates are
invented: they stay empty until someone sets them.

Revision ID: 0023
Revises: 0022
"""

import os

from alembic import op
from sqlalchemy import text

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None

RUNTIME_ROLE = os.environ.get("ABTEILO_RUNTIME_ROLE", "abteilo_app")

# The two starting workflows. Keys never change; names, order and categories can.
DEFAULT_WORKFLOW = """
CREATE FUNCTION core.project_default_workflow() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.board_type = 'kanban' THEN
        INSERT INTO core.project_statuses (company_id, project_id, key, name, category, position) VALUES
            (NEW.company_id, NEW.id, 'todo', 'To do', 'todo', 1),
            (NEW.company_id, NEW.id, 'in_progress', 'In progress', 'progress', 2),
            (NEW.company_id, NEW.id, 'done', 'Done', 'done', 3);
    ELSE
        INSERT INTO core.project_statuses (company_id, project_id, key, name, category, position) VALUES
            (NEW.company_id, NEW.id, 'todo', 'To do', 'todo', 1),
            (NEW.company_id, NEW.id, 'in_progress', 'In progress', 'progress', 2),
            (NEW.company_id, NEW.id, 'review', 'In review', 'progress', 3),
            (NEW.company_id, NEW.id, 'blocked', 'Blocked', 'blocked', 4),
            (NEW.company_id, NEW.id, 'done', 'Done', 'done', 5);
        INSERT INTO core.project_status_moves (company_id, project_id, from_key, to_key)
        SELECT NEW.company_id, NEW.id, m.f, m.t FROM (VALUES
            ('todo', 'in_progress'), ('todo', 'blocked'),
            ('in_progress', 'review'), ('in_progress', 'blocked'), ('in_progress', 'todo'),
            ('review', 'done'), ('review', 'in_progress'),
            ('blocked', 'in_progress'), ('blocked', 'todo'),
            ('done', 'in_progress')) AS m(f, t);
    END IF;
    RETURN NULL;
END $$;
"""

# A task's number comes from its project's counter, under the project's row lock: never reused, never raced.
TASK_NUMBER = """
CREATE FUNCTION core.task_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' OR NEW.project_id IS DISTINCT FROM OLD.project_id THEN
        UPDATE core.projects SET task_counter = task_counter + 1
        WHERE company_id = NEW.company_id AND id = NEW.project_id
        RETURNING task_counter INTO NEW.num;
    END IF;
    RETURN NEW;
END $$;
"""


def _companies():
    # core.companies has FORCE ROW LEVEL SECURITY; memberships has none and names every company with people.
    return op.get_bind().exec_driver_sql("SELECT DISTINCT company_id FROM core.memberships").scalars().all()


def upgrade() -> None:
    op.execute("""
    ALTER TABLE core.projects
        ADD COLUMN board_type text NOT NULL DEFAULT 'scrum' CHECK (board_type IN ('scrum', 'kanban')),
        ADD COLUMN lead_id uuid,
        ADD COLUMN access text NOT NULL DEFAULT 'department' CHECK (access IN ('department', 'company', 'private')),
        ADD COLUMN start_date date,
        ADD COLUMN target_date date,
        ADD COLUMN workflow_name text NOT NULL DEFAULT 'Software workflow'
            CHECK (length(btrim(workflow_name)) BETWEEN 1 AND 40),
        ADD COLUMN any_move boolean NOT NULL DEFAULT false,
        ADD COLUMN task_counter integer NOT NULL DEFAULT 0 CHECK (task_counter >= 0),
        ADD COLUMN deleted_at timestamptz,
        ADD COLUMN deleted_by uuid,
        ADD CONSTRAINT projects_deleted_by_fkey FOREIGN KEY (company_id, deleted_by) REFERENCES core.memberships(company_id, user_id),
        ADD CONSTRAINT projects_deleted_check CHECK ((deleted_at IS NULL) = (deleted_by IS NULL)),
        ADD CONSTRAINT projects_lead_fkey FOREIGN KEY (company_id, lead_id) REFERENCES core.memberships(company_id, user_id),
        ADD CONSTRAINT projects_dates_check CHECK (target_date IS NULL OR start_date IS NULL OR target_date >= start_date);

    CREATE TABLE core.project_statuses (
        company_id uuid NOT NULL,
        project_id uuid NOT NULL,
        key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,31}$'),
        name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 24),
        category text NOT NULL CHECK (category IN ('todo', 'progress', 'blocked', 'done')),
        position integer NOT NULL CHECK (position > 0),
        PRIMARY KEY (company_id, project_id, key),
        FOREIGN KEY (company_id, project_id) REFERENCES core.projects(company_id, id) ON DELETE CASCADE
    );

    CREATE TABLE core.project_status_moves (
        company_id uuid NOT NULL,
        project_id uuid NOT NULL,
        from_key text NOT NULL,
        to_key text NOT NULL CHECK (to_key <> from_key),
        PRIMARY KEY (company_id, project_id, from_key, to_key),
        FOREIGN KEY (company_id, project_id, from_key) REFERENCES core.project_statuses(company_id, project_id, key)
            ON DELETE CASCADE,
        FOREIGN KEY (company_id, project_id, to_key) REFERENCES core.project_statuses(company_id, project_id, key)
            ON DELETE CASCADE
    );

    ALTER TABLE core.tasks
        ADD COLUMN num integer,
        ADD COLUMN description text NOT NULL DEFAULT '' CHECK (length(description) <= 8000),
        ADD COLUMN kind text NOT NULL DEFAULT 'task' CHECK (kind IN ('task', 'story', 'bug')),
        ADD COLUMN priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('highest', 'high', 'medium', 'low', 'lowest')),
        ADD COLUMN rank double precision NOT NULL DEFAULT 0,
        ADD COLUMN in_sprint boolean NOT NULL DEFAULT true,
        ADD COLUMN start_date date,
        ADD COLUMN after_task_id uuid,
        ADD COLUMN deleted_at timestamptz,
        ADD COLUMN deleted_by uuid,
        ADD CONSTRAINT tasks_deleted_by_fkey FOREIGN KEY (company_id, deleted_by) REFERENCES core.memberships(company_id, user_id),
        ADD CONSTRAINT tasks_deleted_check CHECK ((deleted_at IS NULL) = (deleted_by IS NULL)),
        ADD CONSTRAINT tasks_dates_check CHECK (due_date IS NULL OR start_date IS NULL OR due_date >= start_date),
        ADD CONSTRAINT tasks_not_after_itself CHECK (after_task_id IS DISTINCT FROM id),
        ADD CONSTRAINT tasks_company_id_key UNIQUE (company_id, id),
        ADD CONSTRAINT tasks_company_project_id_key UNIQUE (company_id, project_id, id);

    CREATE TABLE core.task_comments (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL,
        task_id uuid NOT NULL,
        author_id uuid NOT NULL,
        body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (company_id, task_id) REFERENCES core.tasks(company_id, id),
        FOREIGN KEY (company_id, author_id) REFERENCES core.memberships(company_id, user_id)
    );
    CREATE INDEX task_comments_task_idx ON core.task_comments (company_id, task_id, created_at);
    """)
    for table in ("project_statuses", "project_status_moves", "task_comments"):
        op.execute(f"ALTER TABLE core.{table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE core.{table} FORCE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY tenant_scope ON core.{table} USING (company_id = core.current_company_id())"
                   " WITH CHECK (company_id = core.current_company_id())")
    op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON core.project_statuses, core.project_status_moves,"
               f" core.task_comments TO {RUNTIME_ROLE}")
    # Who may see a private project is configuration, not business data: people can be removed from it.
    op.execute(f"GRANT DELETE ON core.project_members TO {RUNTIME_ROLE}")
    op.execute(DEFAULT_WORKFLOW)

    # Existing projects get the software workflow (its statuses are the four the old check allowed); existing
    # tasks are numbered in creation order and ranked by assignee, then creation time.
    bind = op.get_bind()
    for company_id in _companies():
        bind.execute(text("SELECT set_config('app.company_id', :c, true)"), {"c": str(company_id)})
        bind.execute(text("""
            INSERT INTO core.project_statuses (company_id, project_id, key, name, category, position)
            SELECT p.company_id, p.id, s.key, s.name, s.category, s.position FROM core.projects p
            CROSS JOIN (VALUES ('todo', 'To do', 'todo', 1), ('in_progress', 'In progress', 'progress', 2),
                               ('review', 'In review', 'progress', 3), ('blocked', 'Blocked', 'blocked', 4),
                               ('done', 'Done', 'done', 5)) AS s(key, name, category, position)"""))
        bind.execute(text("""
            INSERT INTO core.project_status_moves (company_id, project_id, from_key, to_key)
            SELECT p.company_id, p.id, m.f, m.t FROM core.projects p
            CROSS JOIN (VALUES ('todo', 'in_progress'), ('todo', 'blocked'), ('in_progress', 'review'),
                               ('in_progress', 'blocked'), ('in_progress', 'todo'), ('review', 'done'),
                               ('review', 'in_progress'), ('blocked', 'in_progress'), ('blocked', 'todo'),
                               ('done', 'in_progress')) AS m(f, t)"""))
        bind.execute(text("""
            UPDATE core.tasks t SET num = n.num, rank = n.rank FROM (
                SELECT t.id,
                       row_number() OVER (PARTITION BY t.project_id ORDER BY t.created_at, t.ctid) AS num,
                       row_number() OVER (ORDER BY u.display_name NULLS LAST, t.created_at, t.ctid) AS rank
                FROM core.tasks t LEFT JOIN core.users u ON u.id = t.assignee_id) n
            WHERE n.id = t.id"""))
        bind.execute(text("""
            UPDATE core.projects p SET task_counter = coalesce(
                (SELECT max(num) FROM core.tasks t WHERE t.company_id = p.company_id AND t.project_id = p.id), 0)"""))
    bind.execute(text("SELECT set_config('app.company_id', '', true)"))

    op.execute("""
    ALTER TABLE core.tasks
        ALTER COLUMN num SET NOT NULL,
        ADD CONSTRAINT tasks_project_num_key UNIQUE (company_id, project_id, num),
        DROP CONSTRAINT tasks_status_check,
        ADD CONSTRAINT tasks_status_fkey FOREIGN KEY (company_id, project_id, status)
            REFERENCES core.project_statuses(company_id, project_id, key),
        ADD CONSTRAINT tasks_after_fkey FOREIGN KEY (company_id, project_id, after_task_id)
            REFERENCES core.tasks(company_id, project_id, id) ON DELETE SET NULL (after_task_id);
    ALTER TABLE core.tasks ALTER COLUMN status DROP DEFAULT;
    CREATE INDEX tasks_after_idx ON core.tasks (company_id, after_task_id) WHERE after_task_id IS NOT NULL;
    CREATE TRIGGER projects_default_workflow AFTER INSERT ON core.projects
        FOR EACH ROW EXECUTE FUNCTION core.project_default_workflow();
    """)
    op.execute(TASK_NUMBER)
    op.execute("""
    CREATE TRIGGER tasks_number BEFORE INSERT OR UPDATE OF project_id ON core.tasks
        FOR EACH ROW EXECUTE FUNCTION core.task_number();
    """)


def downgrade() -> None:
    # Refused while it would lose work: a status outside the old four, comments, dependencies, or details only the
    # new columns hold.
    bind = op.get_bind()
    for company_id in _companies():
        bind.execute(text("SELECT set_config('app.company_id', :c, true)"), {"c": str(company_id)})
        if bind.execute(text(
            "SELECT (SELECT count(*) FROM core.tasks WHERE status NOT IN ('todo', 'in_progress', 'blocked', 'done')"
            "   OR after_task_id IS NOT NULL OR description <> '' OR start_date IS NOT NULL OR deleted_at IS NOT NULL)"
            " + (SELECT count(*) FROM core.task_comments)"
            " + (SELECT count(*) FROM core.projects WHERE lead_id IS NOT NULL OR access <> 'department'"
            "   OR start_date IS NOT NULL OR target_date IS NOT NULL OR deleted_at IS NOT NULL)"
        )).scalar():
            raise RuntimeError("Downgrade of 0023 stopped: Work Hub data (statuses, comments, dependencies, dates,"
                               " leads or access) would be lost.")
    bind.execute(text("SELECT set_config('app.company_id', '', true)"))
    op.execute("""
    DROP TRIGGER tasks_number ON core.tasks;
    DROP TRIGGER projects_default_workflow ON core.projects;
    DROP FUNCTION core.task_number();
    DROP FUNCTION core.project_default_workflow();
    DROP INDEX core.tasks_after_idx;
    ALTER TABLE core.tasks
        DROP CONSTRAINT tasks_after_fkey,
        DROP CONSTRAINT tasks_status_fkey,
        ALTER COLUMN status SET DEFAULT 'todo',
        ADD CONSTRAINT tasks_status_check CHECK (status IN ('todo', 'in_progress', 'blocked', 'done'));
    DROP TABLE core.task_comments, core.project_status_moves, core.project_statuses;
    ALTER TABLE core.tasks
        DROP CONSTRAINT tasks_project_num_key,
        DROP CONSTRAINT tasks_company_project_id_key,
        DROP CONSTRAINT tasks_company_id_key,
        DROP CONSTRAINT tasks_not_after_itself,
        DROP CONSTRAINT tasks_dates_check,
        DROP CONSTRAINT IF EXISTS tasks_deleted_check,
        DROP CONSTRAINT IF EXISTS tasks_deleted_by_fkey,
        DROP COLUMN IF EXISTS deleted_at, DROP COLUMN IF EXISTS deleted_by,
        DROP COLUMN num, DROP COLUMN description, DROP COLUMN kind, DROP COLUMN priority, DROP COLUMN rank,
        DROP COLUMN in_sprint, DROP COLUMN start_date, DROP COLUMN after_task_id;
    ALTER TABLE core.projects
        DROP CONSTRAINT projects_dates_check,
        DROP CONSTRAINT projects_lead_fkey,
        DROP CONSTRAINT IF EXISTS projects_deleted_check,
        DROP CONSTRAINT IF EXISTS projects_deleted_by_fkey,
        DROP COLUMN IF EXISTS deleted_at, DROP COLUMN IF EXISTS deleted_by,
        DROP COLUMN board_type, DROP COLUMN lead_id, DROP COLUMN access, DROP COLUMN start_date,
        DROP COLUMN target_date, DROP COLUMN workflow_name, DROP COLUMN any_move, DROP COLUMN task_counter;
    """)
    op.execute(f"REVOKE DELETE ON core.project_members FROM {RUNTIME_ROLE}")
