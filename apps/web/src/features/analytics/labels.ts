import type { ReportKind } from '@nexora/shared'

export const EXPENSE_LABEL: Record<string, string> = { rent: 'Rent', salaries: 'Salaries', packaging: 'Packaging', software: 'Software', marketing: 'Marketing', taxes: 'Taxes', other: 'Other' }

export const REPORT_LABEL: Record<ReportKind, { name: string; text: string }> = {
  daily: { name: 'Daily', text: 'One day: sales, profit, ads and messages' },
  weekly: { name: 'Weekly', text: 'A week: sales, profit, products, ads and support' },
  monthly: { name: 'Monthly', text: 'A month: everything, with the costs behind your profit' },
  sales: { name: 'Sales', text: 'Orders, conversion and best-selling products' },
  advertising: { name: 'Advertising', text: 'Spend and results of every campaign' },
  profit: { name: 'Profit', text: 'Each step from sales to net profit' },
  support: { name: 'Customer support', text: 'Messages, answers and what was passed to you' }
}
