"""Чистые правила увязки (спринт 19): ключ сопоставления, однозначность, журнал
досопоставления, кандидаты, несопоставленные части, действующее назначение, вакансия,
упоминания ссылок колонки V."""

from datetime import date

from app.domain.process_roles import is_vacant
from app.domain.risk.linking import (
    EXTERNAL,
    PositionName,
    Resolver,
    candidates,
    descends,
    is_active,
    link_mentions,
    match_key,
    resolved_keys,
    similarity,
    unmatched_parts,
)

POSITIONS = [
    PositionName("dir||Генеральный директор", "Генеральный директор"),
    PositionName("tech||Главный инженер", "Главный инженер"),
    PositionName("dev|a|Директор по развитию", "Директор по развитию"),
    PositionName("dev|b|Директор по развитию", "Директор по развитию"),
    PositionName("client||Руководитель клиентского сервиса", "Руководитель клиентского сервиса"),
]


def test_match_key() -> None:
    assert match_key("  Главный  инженер (врио) [уточнить] ") == "главный инженер"
    assert match_key("Зам. директора «по ЖКХ»") == "зам директора по жкх"
    assert match_key("Подрядчик-ёлка") == "подрядчик-елка"
    assert match_key(None) == ""


def test_resolver_unique_ambiguous_alias() -> None:
    res = Resolver(POSITIONS)
    assert res.resolve("главный инженер (врио)") == "tech||Главный инженер"
    assert res.resolve("Директор по развитию") is None  # две должности — неоднозначно
    assert len(res.same_name("Директор по развитию")) == 2
    assert res.resolve("Служба качества") is None
    res = Resolver(
        POSITIONS,
        aliases={"директор по развитию": "dev|a|Директор по развитию", "служба качества": EXTERNAL},
    )
    assert res.resolve("ДИРЕКТОР по развитию") == "dev|a|Директор по развитию"
    assert res.resolve("Служба качества") == EXTERNAL
    assert resolved_keys("Служба качества; Главный инженер; главный инженер", res) == [
        "tech||Главный инженер"
    ]


def test_unmatched_parts_and_manual_choice() -> None:
    res = Resolver(POSITIONS)
    assert unmatched_parts("Главный инженер; Служба качества", res, []) == ["Служба качества"]
    # ручной выбор должности сверх объяснённых текстом закрывает несопоставленную часть
    assert unmatched_parts("Главный инженер; Служба качества", res,
                           ["tech||Главный инженер", "x"]) == []  # fmt: skip
    assert unmatched_parts("Директор по развитию", res, [None]) == ["Директор по развитию"]
    assert unmatched_parts("Директор по развитию", res, ["dev|b|Директор по развитию"]) == []
    assert unmatched_parts(None, res, []) == []


def test_similarity_and_candidates() -> None:
    assert similarity("ГД", "Генеральный директор") >= 0.9  # аббревиатура
    assert similarity("Главного инженера", "Главный инженер") >= 0.7  # по словам
    assert similarity("инженер", "Главный инженер") >= 0.6  # все слова текста в названии
    assert similarity("Бухгалтер", "Главный инженер") < 0.5
    found = candidates("Клиентский сервис", POSITIONS)
    assert found[0][0].key == "client||Руководитель клиентского сервиса"
    found = candidates("Директор по развитию", POSITIONS)
    assert [p.key for p, s in found if s == 1.0] == [
        "dev|a|Директор по развитию",
        "dev|b|Директор по развитию",
    ]
    assert candidates("Совсем другое", POSITIONS) == []


def test_assignment_rules() -> None:
    on = date(2026, 10, 17)
    assert is_active(None, None, on)
    assert is_active(date(2026, 10, 17), None, on)
    assert not is_active(date(2026, 10, 18), None, on)
    assert is_active(date(2026, 1, 1), date(2026, 10, 17), on)
    assert not is_active(date(2026, 1, 1), date(2026, 10, 16), on)
    assert is_vacant(None) and is_vacant("  ") and is_vacant("Вакансия")
    assert is_vacant("вакансия (с 01.10)") and not is_vacant("Сотрудник 001")


def test_link_mentions_and_tree() -> None:
    text = "Р-2.3-01 «Регламент»; УК 2.2.4 [уточнить] | Р-2.3-01; см. УК 2.2.4; 7 дней; 01.02.2026"
    m = link_mentions(text)
    assert (m.vnd, m.processes) == (2, 2)
    assert link_mentions(None) == link_mentions("")
    assert descends("2.2.4", "2.2") and descends("2.2", "2.2") and descends("2.2.4", "2")
    assert not descends("2.20", "2.2") and not descends("2", "2.2")
