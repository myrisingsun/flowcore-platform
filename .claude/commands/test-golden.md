---
description: Прогнать golden-тесты расчётного ядра
allowed-tools: Bash(pytest:*), Bash(cd backend && pytest:*)
---

Выполни `cd backend && pytest tests/golden -q`. Если есть падения — покажи расхождения по кейсам и предложи правку **кода**; эталон в `docs/tests/golden` не менять.
