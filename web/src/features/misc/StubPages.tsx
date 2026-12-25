import { Callout, Card, LinkButton, PageHeader } from '../../ui';

export function PlaceholderPage({ title, text }: { title: string; text: string }) {
  return (
    <>
      <PageHeader title={title} />
      <Card>
        <Callout tone="info" title="Раздел ещё не спроектирован">
          {text}
        </Callout>
      </Card>
    </>
  );
}

export function Forbidden() {
  return (
    <>
      <PageHeader title="Нет доступа" />
      <Card>
        <p>У вашей роли нет прав на этот раздел. Если доступ нужен для работы, обратитесь к управляющему.</p>
        <div>
          <LinkButton to="/">На главную</LinkButton>
        </div>
      </Card>
    </>
  );
}

export function NotFound() {
  return (
    <>
      <PageHeader title="Страница не найдена" />
      <Card>
        <div>
          <LinkButton to="/">На главную</LinkButton>
        </div>
      </Card>
    </>
  );
}
