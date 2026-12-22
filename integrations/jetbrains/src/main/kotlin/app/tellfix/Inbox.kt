package app.tellfix

import java.awt.BorderLayout
import java.awt.Component
import java.awt.GridLayout
import java.awt.event.MouseAdapter
import java.awt.event.MouseEvent
import javax.swing.*

internal fun button(label: String, action: () -> Unit) = JButton(label).apply {
    addActionListener { action() }
}

internal fun row(vararg items: Component) = JPanel(GridLayout(1, 0, 4, 0)).apply {
    items.forEach { add(it) }
}

internal fun column(vararg items: Component) = JPanel(GridLayout(0, 1, 0, 4)).apply {
    items.forEach { add(it) }
}

internal fun plainText(value: String) = JTextArea(value).apply {
    isEditable = false
    lineWrap = true
    wrapStyleWord = true
    isOpaque = false
    font = UIManager.getFont("Label.font")
    caretPosition = 0
    columns = 24
}

internal class Inbox(
    options: List<Workspace>,
    selected: Workspace,
    reports: List<Report>,
    select: (Workspace) -> Unit,
    open: (Report) -> Unit,
    refresh: () -> Unit,
) : JPanel(BorderLayout(0, 6)) {
    val projects = JComboBox(options.toTypedArray()).apply {
        selectedItem = selected
        addActionListener {
            val next = selectedItem as? Workspace
            if (next != null && next != selected) select(next)
        }
    }
    val badge = JLabel("${reports.count { it.status == "new" }} new", SwingConstants.CENTER)
    val list = JList(reports.toTypedArray()).apply {
        selectionMode = ListSelectionModel.SINGLE_SELECTION
        cellRenderer = ListCellRenderer { view, report, _, selectedRow, _ ->
            // No JLabel ever receives a report string starting with Swing's HTML marker.
            val lines = listOf(
                "${report.kind} · ${report.status.replace('_', ' ')} · ${report.age()}",
                "› ${report.title}",
                "↳ ${report.page}",
            )
            column(*lines.map {
                JLabel(it).apply { foreground = if (selectedRow) view.selectionForeground else view.foreground }
            }.toTypedArray()).apply {
                background = if (selectedRow) view.selectionBackground else view.background
                border = BorderFactory.createEmptyBorder(5, 6, 5, 6)
            }
        }
        addMouseListener(object : MouseAdapter() {
            override fun mouseClicked(e: MouseEvent) {
                if (!SwingUtilities.isLeftMouseButton(e)) return
                val index = locationToIndex(e.point)
                if (index >= 0 && getCellBounds(index, index).contains(e.point)) open(reports[index])
            }
        })
        registerKeyboardAction({ selectedValue?.let(open) }, KeyStroke.getKeyStroke("ENTER"), WHEN_FOCUSED)
    }

    init {
        add(column(projects, row(badge, button("Refresh", refresh))), BorderLayout.NORTH)
        add(if (reports.isEmpty()) JLabel("No new or open reports.", SwingConstants.CENTER) else JScrollPane(list))
    }
}
