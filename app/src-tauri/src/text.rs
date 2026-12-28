// Russian when the system is, English otherwise, like the cli.

pub struct Text {
    pub open: &'static str,
    pub autostart: &'static str,
    pub quit: &'static str,
    pub calm: &'static str,
    pub memory: &'static str,
    pub of: &'static str,
    pub abandoned_title: &'static str,
    pub abandoned_body: &'static str,
    pub abandoned_found: &'static str,
    pub heavy_title: &'static str,
    pub heavy_body: &'static str,
    pub low_title: &'static str,
    pub low_body: &'static str,
    pub flagged_menu: &'static str,
    pub node: &'static str,
}

const EN: Text = Text {
    open: "Open dashboard",
    autostart: "Start with Windows",
    quit: "Quit",
    calm: "All calm",
    memory: "Memory",
    of: "of",
    abandoned_title: "Node process left behind",
    abandoned_body: "{list}: nobody is using it anymore. Open the dashboard to stop it.",
    abandoned_found: "{n} node processes look left behind, holding {mem}",
    heavy_title: "A node process grew past 4 GB",
    heavy_body: "{list} uses {mem}. Restart it if it keeps growing.",
    low_title: "Memory is running out",
    low_body: "{free} free of {total}. Node takes {node}.",
    flagged_menu: "Left behind: {n} ({mem}), open the dashboard",
    node: "node: {n} processes, {mem}",
};

const RU: Text = Text {
    open: "Открыть панель",
    autostart: "Запускать вместе с Windows",
    quit: "Выход",
    calm: "Всё спокойно",
    memory: "Память",
    of: "из",
    abandoned_title: "Брошенный node-процесс",
    abandoned_body: "{list}: им больше никто не пользуется. Остановить можно на панели.",
    abandoned_found: "Похоже, брошены node-процессы: {n}, держат {mem}",
    heavy_title: "Node-процесс вырос больше 4 ГБ",
    heavy_body: "{list} занимает {mem}. Если продолжит расти, перезапустите его.",
    low_title: "Заканчивается память",
    low_body: "Свободно {free} из {total}. Node занимает {node}.",
    flagged_menu: "Брошено: {n} ({mem}), открыть панель",
    node: "node: процессов {n}, {mem}",
};

pub fn is_russian() -> bool {
    sys_locale::get_locale()
        .map(|l| l.to_lowercase().starts_with("ru"))
        .unwrap_or(false)
}

pub fn text() -> &'static Text {
    if is_russian() {
        &RU
    } else {
        &EN
    }
}

pub fn fill(template: &str, vars: &[(&str, String)]) -> String {
    let mut out = template.to_string();
    for (k, v) in vars {
        out = out.replace(&format!("{{{k}}}"), v);
    }
    out
}

pub fn bytes(n: u64) -> String {
    let n = n as f64;
    if n >= 1e9 {
        format!("{:.1} GB", n / 1e9)
    } else if n >= 1e7 {
        format!("{:.0} MB", n / 1e6)
    } else {
        format!("{:.1} MB", n / 1e6)
    }
}
