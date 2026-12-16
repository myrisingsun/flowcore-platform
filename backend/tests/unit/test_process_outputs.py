"""Набор связи «процесс → процесс» (спринт 43, ADR-33): план сведения передач пары к выходам
набора — без БД. Названия — только синтетика."""

from app.db.models import ProcessFlow, ProcessOutput
from app.services.process_outputs import _plan


def output(i: int) -> ProcessOutput:
    name = f"Синт-выход {i}"
    return ProcessOutput(id=i, process_number="2.1", name=name, name_key=name.casefold())


def flow(i: int, output_id: int | None, name: str = "") -> ProcessFlow:
    return ProcessFlow(
        id=i, source_number="2.1", target_number="3.1", output_id=output_id, name=name,
        name_key=name.casefold(),
    )  # fmt: skip


OUTPUTS = {i: output(i) for i in (1, 2, 3)}


def test_new_pair_without_outputs_gets_unnamed_flow() -> None:
    pair = _plan("2.1", "3.1", [], [], {})
    assert (pair.unnamed, pair.add, pair.remove, pair.reuse, pair.net) == (True, [], [], None, 1)
    assert pair.changed


def test_new_pair_with_outputs() -> None:
    pair = _plan("2.1", "3.1", [], [2, 1, 2], OUTPUTS)
    assert [o.id for o in pair.add] == [2, 1]
    assert (pair.unnamed, pair.net, pair.wanted) == (False, 2, 2)


def test_unnamed_flow_becomes_first_new_output() -> None:
    plain = flow(10, None)
    pair = _plan("2.1", "3.1", [plain], [1, 2], OUTPUTS)
    assert pair.reuse is plain
    assert [o.id for o in pair.add] == [1, 2]
    assert (pair.remove, pair.net) == ([], 1)


def test_remaining_flows_are_kept_and_missing_removed() -> None:
    one, two = flow(10, 1, "Синт-выход 1"), flow(11, 2, "Синт-выход 2")
    pair = _plan("2.1", "3.1", [one, two], [2, 3], OUTPUTS)
    assert pair.remove == [one]
    assert [o.id for o in pair.add] == [3]
    assert (pair.reuse, pair.unnamed, pair.net) == (None, False, 0)


def test_empty_set_keeps_link_as_unnamed_flow() -> None:
    one = flow(10, 1, "Синт-выход 1")
    pair = _plan("2.1", "3.1", [one], [], OUTPUTS)
    assert (pair.remove, pair.unnamed, pair.net) == ([one], True, 0)
    plain = flow(11, None)
    same = _plan("2.1", "3.1", [plain], [], OUTPUTS)
    assert not same.changed and same.net == 0


def test_unnamed_and_legacy_flows_removed_when_set_is_kept() -> None:
    """Передача без названия рядом с выходами и передача с названием без выхода (до
    справочника) в набор не входят."""
    one, plain, legacy = flow(10, 1, "Синт-выход 1"), flow(11, None), flow(12, None, "Синт-старое")
    pair = _plan("2.1", "3.1", [one, plain, legacy], [1], OUTPUTS)
    assert sorted(f.id for f in pair.remove) == [11, 12]
    assert (pair.add, pair.reuse, pair.net) == ([], None, -2)
