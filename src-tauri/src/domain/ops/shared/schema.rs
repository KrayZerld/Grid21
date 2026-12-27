use crate::domain::core::{
    types::{ColumnMeta, ColumnType},
    workspace::WorkspaceManager,
};

pub fn insert_column(
    columns: &mut Vec<ColumnMeta>,
    at: usize,
    base: &str,
    data_type: ColumnType,
) -> String {
    let col_id = WorkspaceManager::next_col_id(columns);
    let mut name = base.to_owned();
    let mut suffix = 2;
    while columns.iter().any(|c| c.name.eq_ignore_ascii_case(&name)) {
        name = format!("{base}_{suffix}");
        suffix += 1;
    }
    columns.insert(
        at,
        ColumnMeta {
            col_id: col_id.clone(),
            name,
            data_type,
            width: 140.0,
        },
    );
    col_id
}
