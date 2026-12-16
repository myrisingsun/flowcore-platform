from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, UploadFile
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_edit
from app.api.imports import _read
from app.api.risk.deps import risk_module
from app.api.schemas import RiskImportOut
from app.db.models import User
from app.db.risk_models import RiskImport
from app.db.session import get_session
from app.services import risk_import

router = APIRouter(prefix="/imports")


def _out(imp: RiskImport, login: str | None) -> dict[str, Any]:
    return {
        "id": imp.id,
        "file_name": imp.file_name,
        "created_at": imp.created_at,
        "uploaded_by": login,
        "report": imp.report,
    }


@router.post("/v3", response_model=RiskImportOut, status_code=201)
async def upload_v3(
    file: Annotated[UploadFile, File()],
    user: User = Depends(require_edit()),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Книга «Матрица управления рисками v3» (.xlsx ≤ 10 МБ, 11 листов). Повтор той же
    книги не создаёт дублей: отчёт показывает дифф по листам (new/changed/unchanged/missing),
    несопоставленное, флаги качества и сверку кода/балла/зоны с файлом."""
    data = await _read(file)
    imp = await risk_import.import_v3(session, contour, file.filename or "", data, user.id)
    await session.refresh(imp, ["created_at"])
    return _out(imp, user.login)


@router.get("", response_model=list[RiskImportOut])
async def list_imports(
    contour: str = Depends(risk_module), session: AsyncSession = Depends(get_session)
) -> list[dict[str, Any]]:
    """История загрузок книги рисков контура, новые сверху."""
    rows = await session.execute(
        select(RiskImport, User.login)
        .outerjoin(User, User.id == RiskImport.uploaded_by)
        .where(RiskImport.contour == contour)
        .order_by(RiskImport.id.desc())
    )
    return [_out(imp, login) for imp, login in rows.all()]
