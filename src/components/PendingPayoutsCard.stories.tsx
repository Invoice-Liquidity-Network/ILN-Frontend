import type { Meta, StoryObj } from '@storybook/react-vite';
import PendingPayoutsCard from './PendingPayoutsCard';

const meta: Meta<typeof PendingPayoutsCard> = {
  title: 'Components/PendingPayoutsCard',
  component: PendingPayoutsCard,
  parameters: {
    layout: 'padded',
  },
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof meta>;

export const WithRecipientAddress: Story = {
  args: {
    address: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  },
};

export const Disconnected: Story = {
  args: {
    address: null,
  },
};
